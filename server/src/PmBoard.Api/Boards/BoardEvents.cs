using System.Collections.Concurrent;
using System.Text.Json;
using System.Threading.Channels;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PmBoard.Api.Data;

namespace PmBoard.Api.Boards;

/// <summary>A change on a board, in 0.x's event shape: entity item|design|plan|sprint|milestone, the key, and the action.</summary>
public record BoardEvent(Guid Board, string Entity, string Id, string Action);

/// <summary>
/// Listens on the Postgres channel board_changes (the triggers in migration BoardChangeNotify) and
/// hands each change to the browsers that watch that board. One connection for the whole server.
/// If it drops, it reconnects, and each watcher gets a "resync" so it loads the board again.
/// </summary>
public sealed class BoardEvents(NpgsqlDataSource dataSource, ILogger<BoardEvents> log) : BackgroundService
{
    private readonly ConcurrentDictionary<Guid, Channel<BoardEvent>> _watchers = new();

    private const int QueueSize = 256;

    /// <summary>
    /// A watcher's queue. Bounded, so a browser that stops reading never fills the server's memory: when
    /// the queue is full, it is emptied and holds one "resync", so the browser loads again and misses nothing.
    /// </summary>
    public (Guid Id, ChannelReader<BoardEvent> Reader) Watch()
    {
        var ch = Channel.CreateUnbounded<BoardEvent>();
        var id = Guid.NewGuid();
        _watchers[id] = ch;
        return (id, ch.Reader);
    }

    public void Unwatch(Guid id)
    {
        if (_watchers.TryRemove(id, out var ch)) ch.Writer.TryComplete();
    }

    /// <summary>How many browsers watch. A browser that goes away is unwatched, or its queue would stay for good.</summary>
    public int Watching => _watchers.Count;

    /// <summary>True once the LISTEN is in place. Tests wait for it.</summary>
    public bool Listening { get; private set; }

    private void Publish(BoardEvent e)
    {
        foreach (var ch in _watchers.Values)
        {
            if (ch.Reader.Count >= QueueSize)
            {
                while (ch.Reader.TryRead(out _)) { }
                ch.Writer.TryWrite(Resync);
            }
            else ch.Writer.TryWrite(e);
        }
    }

    /// <summary>
    /// Says that a board was made, renamed or given a new slug. The triggers tell of records only, and
    /// without this a page that is open keeps the old name and slug. Call it in the write's transaction:
    /// Postgres sends it at the commit.
    /// </summary>
    public static Task Changed(BoardDb db, Board board, string action) =>
        db.Database.ExecuteSqlAsync($"SELECT pg_notify('board_changes', json_build_object('board', {board.Id}, 'entity', 'board', 'id', {board.Slug}, 'action', {action})::text)");

    private static readonly BoardEvent Resync = new(Guid.Empty, "board", "", "resync");

    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        var first = true;
        while (!stop.IsCancellationRequested)
        {
            try
            {
                await using var conn = await dataSource.OpenConnectionAsync(stop);
                conn.Notification += (_, n) =>
                {
                    try
                    {
                        var e = JsonSerializer.Deserialize<NotifyPayload>(n.Payload);
                        if (e is not null) Publish(new BoardEvent(e.board, e.entity, e.id, e.action));
                    }
                    catch (JsonException ex)
                    {
                        log.LogWarning(ex, "Unreadable board_changes payload {Payload}", n.Payload);
                    }
                };
                await using (var cmd = new NpgsqlCommand("LISTEN board_changes", conn))
                {
                    await cmd.ExecuteNonQueryAsync(stop);
                }
                Listening = true;
                if (!first)
                {
                    // Changes may have happened while the connection was down.
                    Publish(Resync);
                }
                first = false;
                while (!stop.IsCancellationRequested)
                {
                    await conn.WaitAsync(stop);
                }
            }
            catch (OperationCanceledException) when (stop.IsCancellationRequested)
            {
                return;
            }
            catch (Exception ex)
            {
                Listening = false;
                log.LogWarning(ex, "Lost the board_changes listener, reconnecting in 2 s");
                await Task.Delay(TimeSpan.FromSeconds(2), stop).ContinueWith(_ => { });
            }
        }
    }

    private sealed record NotifyPayload(Guid board, string entity, string id, string action);
}

public static class EventRoutes
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>
    /// Two server-sent event streams with 0.x's payload, data: {"entity":"item","id":"SB-042","action":"update"}.
    /// GET /api/boards/{slug}/events is one board's. GET /api/events is every board's, and each event also
    /// has "board", the slug: a browser gives one server about six connections over HTTP/1.1, so the
    /// dashboard, which shows every board, opens this one and not one stream for each board.
    /// It also says when a board is made or renamed: entity "board", with the slug as the id.
    /// A "resync" event asks the client to load again. A comment line every 30 s keeps proxies from
    /// closing the stream.
    /// </summary>
    public static void MapEventRoutes(this WebApplication app)
    {
        app.MapGet(
            "/api/boards/{slug}/events",
            async (string slug, HttpContext http, BoardDb db, BoardEvents events) =>
            {
                var board = await db.Boards.AsNoTracking().Where(p => p.Slug == slug).Select(p => (Guid?)p.Id).SingleOrDefaultAsync();
                if (board is null)
                {
                    http.Response.StatusCode = 404;
                    return;
                }
                await Stream(http, events, e =>
                    // 0.x has no event for the board itself, so this stream has none.
                    Task.FromResult<object?>(e.Board == board && e.Entity != "board" || e.Action == "resync" ? new { entity = e.Entity, id = e.Id, action = e.Action } : null));
            }
        );
        app.MapGet(
            "/api/events",
            (HttpContext http, BoardDb db, BoardEvents events) =>
                Stream(http, events, async e =>
                {
                    if (e.Action == "resync") return new { entity = e.Entity, id = e.Id, action = e.Action };
                    // Read for each event, not kept: a rename gives a board a new slug.
                    var slug = await db.Boards.AsNoTracking().Where(p => p.Id == e.Board).Select(p => p.Slug).SingleOrDefaultAsync(http.RequestAborted);
                    return slug is null ? null : new { board = slug, entity = e.Entity, id = e.Id, action = e.Action };
                })
        );
    }

    /// <summary>Sends each event as <paramref name="payload"/> shapes it, and passes over the ones it answers null for.</summary>
    private static async Task Stream(HttpContext http, BoardEvents events, Func<BoardEvent, Task<object?>> payload)
    {
        var ct = http.RequestAborted;
        http.Response.Headers.ContentType = "text/event-stream";
        http.Response.Headers.CacheControl = "no-cache";
        http.Response.Headers["X-Accel-Buffering"] = "no";
        var (id, reader) = events.Watch();
        try
        {
            await http.Response.WriteAsync(": connected\n\n", ct);
            await http.Response.Body.FlushAsync(ct);
            while (!ct.IsCancellationRequested)
            {
                using var tick = CancellationTokenSource.CreateLinkedTokenSource(ct);
                tick.CancelAfter(TimeSpan.FromSeconds(30));
                BoardEvent? e = null;
                try
                {
                    e = await reader.ReadAsync(tick.Token);
                }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested) { }
                var line = ": keepalive\n\n";
                if (e is not null)
                {
                    if (await payload(e) is not { } shown) continue;
                    line = "data: " + JsonSerializer.Serialize(shown, Json) + "\n\n";
                }
                await http.Response.WriteAsync(line, ct);
                await http.Response.Body.FlushAsync(ct);
            }
        }
        catch (OperationCanceledException) { }
        catch (ChannelClosedException) { }
        finally
        {
            events.Unwatch(id);
        }
    }
}
