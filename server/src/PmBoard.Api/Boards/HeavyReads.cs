using System.Threading.RateLimiting;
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
}
