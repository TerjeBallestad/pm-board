using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.RateLimiting;

namespace PmBoard.Api.Boards;

/// <summary>
/// The reads that load a whole list or board run a few at a time, and the others wait their turn. Each
/// one holds the rows of a list and a compressor (brotli takes megabytes of its own), and Home asks for
/// about 36 of them at once: with no limit the server went over its 384 MiB (22 Dec 2026). More at once
/// is not faster, as shaping and compressing are processor work. The prompts (ContextRoutes) load a whole
/// board each and wait here too: ten at once took 371 MiB.
///
/// A read of one record does not wait here, so `pm get` answers while a dashboard loads.
/// </summary>
public static class HeavyReads
{
    public const string Policy = "heavy-reads";

    public const int AtOnce = 3;

    /// <summary>The most a heavy read may have as its body, in bytes. A prompt names one record in some 50.</summary>
    public const int MaxBody = 64 * 1024;

    public static void AddHeavyReads(this IServiceCollection services) =>
        services.AddRateLimiter(o =>
            o.AddConcurrencyLimiter(Policy, c =>
            {
                c.PermitLimit = AtOnce;
                // No read is refused: this limits memory, not callers.
                c.QueueLimit = int.MaxValue;
                c.QueueProcessingOrder = QueueProcessingOrder.OldestFirst;
            })
        );

    /// <summary>
    /// The limiter, after a step that takes in the body of a heavy POST. The limiter gives a place before
    /// the route reads anything, so a client that sends its body slowly, or never, held a place all that
    /// time, and three of them stopped every list. A request that waits, here or for its place, has no
    /// database connection: only the route opens one.
    /// </summary>
    public static void UseHeavyReads(this WebApplication app)
    {
        app.Use(
            async (ctx, next) =>
            {
                if (HttpMethods.IsPost(ctx.Request.Method) && ctx.GetEndpoint()?.Metadata.GetMetadata<EnableRateLimitingAttribute>()?.PolicyName == Policy)
                {
                    // Kestrel answers 413 to a longer one.
                    if (ctx.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } max) max.MaxRequestBodySize = MaxBody;
                    var body = new MemoryStream();
                    await ctx.Request.Body.CopyToAsync(body, ctx.RequestAborted);
                    body.Position = 0;
                    ctx.Request.Body = body;
                }
                await next();
            }
        );
        app.UseRateLimiter();
    }
}
