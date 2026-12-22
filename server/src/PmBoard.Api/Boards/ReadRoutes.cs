using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using PmBoard.Api.Data;

namespace PmBoard.Api.Boards;

/// <summary>
/// The read side of the 0.x API, per board: /api/boards/{slug}/items is 0.x's /api/items for that
/// board, with the same filters and the same JSON (V0Json).
/// </summary>
public static class ReadRoutes
{
    public static void MapReadRoutes(this WebApplication app)
    {
        app.MapGet(
            "/api/boards",
            async (BoardDb db) =>
                await db.Boards.OrderBy(p => p.Slug).Select(p => new { slug = p.Slug, name = p.Name }).ToListAsync()
        );

        var g = app.MapGroup("/api/boards/{slug}");

        g.MapGet(
            "/config",
            async (string slug, BoardDb db) =>
                await Board(db, slug) is { } p ? Results.Json(Config(p)) : NotFound()
        );

        g.MapGet(
            "/items",
            async (string slug, BoardDb db, HttpResponse res, string? type, string? stage, string? priority, string? sprintId, string? frontier, string? allClaims, string? sort, string? limit, string? fields, string? derived, string? state, string? label) =>
            {
                var lq = ListQuery.Parse(sort, limit, fields);
                if (lq.Refusal is { } refused) return refused;
                if (state is not null && !ItemState.All.Contains(state) || state == ItemState.Archived)
                {
                    return Write.Error(400, "state must be backlog, active or done (archived items: /items/archived)");
                }
                if (await Board(db, slug) is not { } p) return NotFound();
                var q = Live(db, p, RecordKind.Item);
                if (type is not null) q = q.Where(r => r.Type == type);
                if (stage is not null) q = q.Where(r => r.Stage == stage);
                if (priority is not null) q = q.Where(r => r.Priority == priority);
                if (sprintId is not null) q = q.Where(r => r.SprintKey == sprintId);
                var items = await lq.Rows(q);
                if (frontier == "true")
                {
                    items = Frontier(p, items, await Live(db, p, RecordKind.Item).WithoutBody().ToListAsync(), allClaims == "true");
                }
                if (label is not null) items = items.Where(r => HasLabel(r, label)).ToList();
                // DD-043's derived states: added only when asked, so the 0.x shape stays as it was.
                var facts = derived == "true" || state is not null ? await BoardFacts.Load(db, p) : null;
                if (state is not null) items = items.Where(r => facts!.State(r) == state).ToList();
                return lq.Answer(db, res, items, derived == "true" ? facts : null);
            }
        ).RequireRateLimiting(HeavyReads.Policy);

        g.MapGet(
            "/items/archived",
            async (string slug, BoardDb db, string? type, string? derived) =>
            {
                if (await Board(db, slug) is not { } p) return NotFound();
                var q = db.Records.Where(r => r.BoardId == p.Id && r.Kind == RecordKind.Item && r.ArchivedAt != null);
                if (type is not null) q = q.Where(r => r.Type == type);
                var rows = await q.OrderBy(r => r.Key).ToListAsync();
                return Results.Json(Stream(db, rows, await Facts(db, p, RecordKind.Item, derived)));
            }
        ).RequireRateLimiting(HeavyReads.Policy);

        g.MapGet("/items/{key}", (string slug, string key, BoardDb db, string? derived) => One(db, slug, RecordKind.Item, key, derived));

        g.MapGet(
            "/designs",
            async (string slug, BoardDb db, HttpResponse res, string? sprintId, string? sort, string? limit, string? fields, string? derived) =>
            {
                var lq = ListQuery.Parse(sort, limit, fields);
                if (lq.Refusal is { } refused) return refused;
                if (await Board(db, slug) is not { } p) return NotFound();
                var q = Live(db, p, RecordKind.Design);
                if (sprintId is not null) q = q.Where(r => r.SprintKey == sprintId);
                return lq.Answer(db, res, await lq.Rows(q), await Facts(db, p, RecordKind.Design, derived));
            }
        ).RequireRateLimiting(HeavyReads.Policy);
        g.MapGet("/designs/{key}", (string slug, string key, BoardDb db, string? derived) => One(db, slug, RecordKind.Design, key, derived));

        g.MapGet(
            "/plans",
            async (string slug, BoardDb db, HttpResponse res, string? sprintId, string? sort, string? limit, string? fields, string? derived) =>
            {
                var lq = ListQuery.Parse(sort, limit, fields);
                if (lq.Refusal is { } refused) return refused;
                if (await Board(db, slug) is not { } p) return NotFound();
                var q = Live(db, p, RecordKind.Plan);
                if (sprintId is not null) q = q.Where(r => r.SprintKey == sprintId);
                return lq.Answer(db, res, await lq.Rows(q), await Facts(db, p, RecordKind.Plan, derived));
            }
        ).RequireRateLimiting(HeavyReads.Policy);
        g.MapGet("/plans/{key}", (string slug, string key, BoardDb db, string? derived) => One(db, slug, RecordKind.Plan, key, derived));

        g.MapGet(
            "/sprints",
            async (string slug, BoardDb db, HttpResponse res, string? sort, string? limit, string? fields, string? derived) =>
            {
                var lq = ListQuery.Parse(sort, limit, fields);
                if (lq.Refusal is { } refused) return refused;
                if (await Board(db, slug) is not { } p) return NotFound();
                return lq.Answer(db, res, await lq.Rows(Live(db, p, RecordKind.Sprint)), await Facts(db, p, RecordKind.Sprint, derived));
            }
        ).RequireRateLimiting(HeavyReads.Policy);
        g.MapGet(
            "/sprints/{key}",
            async (string slug, string key, BoardDb db, string? derived) =>
            {
                if (await Board(db, slug) is not { } p) return NotFound();
                var sprint = await Live(db, p, RecordKind.Sprint).SingleOrDefaultAsync(r => r.Key == key);
                if (sprint is null) return NotFound();
                var o = (await Shape(db, [sprint]))[0]!.AsObject();
                (await Facts(db, p, RecordKind.Sprint, derived))?.Decorate(o, sprint);
                foreach (var (name, kind) in new[] { ("items", RecordKind.Item), ("designs", RecordKind.Design), ("plans", RecordKind.Plan) })
                {
                    var rs = await Live(db, p, kind).Where(r => r.SprintKey == key).OrderBy(r => r.Key).ToListAsync();
                    var shaped = await Shape(db, rs);
                    // 0.x embeds the raw records here, without the `tests` it merges in everywhere else.
                    foreach (var x in shaped) x!.AsObject().Remove("tests");
                    o[name] = shaped;
                }
                return Results.Json(o);
            }
        ).RequireRateLimiting(HeavyReads.Policy);

        // One task by its key, with the key of its plan. 0.x had no such route: a task was read
        // through its plan, so `pm get TASK-NNN` printed the whole plan (DD-026).
        g.MapGet(
            "/tasks/{key}",
            async (string slug, string key, BoardDb db) =>
            {
                if (await Board(db, slug) is not { } p) return NotFound();
                var task = await db.Records.AsNoTracking()
                    .SingleOrDefaultAsync(r => r.BoardId == p.Id && r.Kind == RecordKind.Task && r.Key == key && r.ArchivedAt == null);
                if (task is null) return NotFound();
                var plan = await db.Records.AsNoTracking().SingleOrDefaultAsync(r => r.Id == task.ParentId && r.ArchivedAt == null);
                if (plan is null) return NotFound();
                var o = (await Shape(db, [task]))[0]!.AsObject();
                o["planId"] = plan.Key;
                return Results.Json(o);
            }
        );

        g.MapGet(
            "/milestones",
            async (string slug, BoardDb db) =>
                await Board(db, slug) is { } p
                    ? Results.Json(await Shape(db, await Live(db, p, RecordKind.Milestone).OrderBy(r => r.Key).ToListAsync()))
                    : NotFound()
        );
        g.MapGet("/milestones/{key}", (string slug, string key, BoardDb db) => One(db, slug, RecordKind.Milestone, key));

        g.MapGlossaryRoutes();
    }

    /// <summary>
    /// The facts a read of one kind needs for ?derived=true, or null: without the flag a read keeps
    /// the 0.x shape. Only projects need the progress.
    /// </summary>
    private static async Task<BoardFacts?> Facts(BoardDb db, Board p, string kind, string? derived) =>
        derived == "true" ? await BoardFacts.Load(db, p, projects: kind == RecordKind.Sprint) : null;

    private static bool HasLabel(Record r, string label) =>
        r.Fields.RootElement.TryGetProperty("labels", out var a) && a.ValueKind == JsonValueKind.Array
        && a.EnumerateArray().Any(x => x.ValueKind == JsonValueKind.String && x.GetString() == label.ToLowerInvariant());

    internal static IResult NotFound() => Results.Json(new { error = "Not found" }, statusCode: 404);

    internal static Task<Board?> Board(BoardDb db, string slug) =>
        db.Boards.AsNoTracking().SingleOrDefaultAsync(p => p.Slug == slug);

    internal static IQueryable<Record> Live(BoardDb db, Board p, string kind) =>
        db.Records.AsNoTracking().Where(r => r.BoardId == p.Id && r.Kind == kind && r.ArchivedAt == null);

    private static async Task<IResult> One(BoardDb db, string slug, string kind, string key, string? derived = null)
    {
        if (await Board(db, slug) is not { } p) return NotFound();
        var r = await Live(db, p, kind).SingleOrDefaultAsync(x => x.Key == key);
        return r is null ? NotFound() : Results.Json((await Shape(db, [r], await Facts(db, p, kind, derived)))[0]);
    }

    /// <summary>The records without their bodies: a body is most of an item, and a read that only counts or
    /// sorts items has no use for it. Every other column of Record is here.</summary>
    internal static IQueryable<Record> WithoutBody(this IQueryable<Record> q) =>
        q.Select(r => new Record
        {
            Id = r.Id, BoardId = r.BoardId, Key = r.Key, Prefix = r.Prefix, Number = r.Number, Kind = r.Kind, Type = r.Type,
            ParentId = r.ParentId, Position = r.Position, Title = r.Title, Stage = r.Stage, Status = r.Status, Priority = r.Priority,
            SprintKey = r.SprintKey, BlockedBy = r.BlockedBy, Assignee = r.Assignee, AssignedAt = r.AssignedAt,
            CreatedAt = r.CreatedAt, UpdatedAt = r.UpdatedAt, DoneAt = r.DoneAt, ArchivedAt = r.ArchivedAt, Fields = r.Fields,
        });

    /// <summary>All of <see cref="Stream"/> at once, for a caller that needs the whole answer.</summary>
    internal static async Task<JsonArray> Shape(BoardDb db, List<Record> records, BoardFacts? facts = null)
    {
        var shaped = new JsonArray();
        await foreach (var o in Stream(db, records, facts)) shaped.Add((JsonNode)o);
        return shaped;
    }

    /// <summary>How many records <see cref="Stream"/> holds with their tasks and comments at a time.</summary>
    private const int Batch = 20;

    /// <summary>
    /// The 0.x JSON for each record, with its comments, and a plan's tasks in plan order. With facts, the
    /// derived fields too. With <paramref name="keys"/>, only those keys, and it does not read the tasks'
    /// text and the comments when no key needs them.
    ///
    /// It reads and shapes a few records at a time, and the answer is written as they come: the plans of
    /// one real board are 5 MB of JSON and several times that in objects, and Home asks for every board.
    /// </summary>
    internal static async IAsyncEnumerable<JsonObject> Stream(BoardDb db, List<Record> records, BoardFacts? facts = null, string[]? keys = null, [EnumeratorCancellation] CancellationToken stop = default)
    {
        bool Wants(string key) => keys is null || keys.Contains(key);
        foreach (var batch in records.Chunk(Batch))
        {
            var ids = batch.Select(r => r.Id).ToList();
            List<Record> tasks = [];
            if (Wants("tasks") || Wants("work"))
            {
                var q = db.Records.AsNoTracking().Where(t => t.ParentId != null && ids.Contains(t.ParentId.Value)).OrderBy(t => t.Position);
                // The derived `work` needs only which tasks there are, and which are done.
                tasks = Wants("tasks")
                    ? await q.ToListAsync(stop)
                    : await q.Select(t => new Record { Id = t.Id, Key = t.Key, Kind = t.Kind, ParentId = t.ParentId, Status = t.Status }).ToListAsync(stop);
            }
            List<Guid> commented = [.. Wants("comments") || Wants("progressNotes") ? ids : [], .. Wants("tasks") ? tasks.Select(t => t.Id) : []];
            var comments = (commented.Count == 0 ? [] : await db.Comments.AsNoTracking().Where(c => commented.Contains(c.RecordId)).ToListAsync(stop))
                .OrderBy(c => c.Position)
                .ThenBy(c => c.Seq)
                .ToLookup(c => c.RecordId);
            var tasksByPlan = tasks.ToLookup(t => t.ParentId!.Value);
            foreach (var r in batch)
            {
                var o = V0Json.Record(
                    r,
                    comments[r.Id].ToList(),
                    r.Kind == RecordKind.Plan && Wants("tasks") ? tasksByPlan[r.Id].Select(t => (t, (IReadOnlyList<Comment>)comments[t.Id].ToList())).ToList() : null
                );
                facts?.Decorate(o, r, tasksByPlan[r.Id]);
                if (keys is not null)
                {
                    foreach (var k in o.Select(kv => kv.Key).Where(k => !keys.Contains(k)).ToList()) o.Remove(k);
                }
                yield return o;
            }
        }
    }

    /// <summary>
    /// 0.x's ?frontier=true: open, not a non-frontier type (entityTypes.*.frontier = false), not
    /// live-claimed unless allClaims, and no blocker that is still open. 0.x took a closed item for an
    /// open one here; closed is not open anywhere (DD-044, point 7).
    /// </summary>
    private static List<Record> Frontier(Board p, List<Record> items, List<Record> active, bool allClaims)
    {
        var cfg = new BoardConfig(p);
        var nonFrontier = cfg.NonFrontier();
        var byKey = active.ToDictionary(r => r.Key);
        var now = DateTimeOffset.UtcNow;
        bool ClaimLive(Record r) => cfg.ClaimLive(r, now);

        return items
            .Where(BoardFacts.IsOpen)
            .Where(r => r.Type is null || !nonFrontier.Contains(r.Type))
            .Where(r => allClaims || !ClaimLive(r))
            .Where(r => !r.BlockedBy.Any(b => byKey.TryGetValue(b, out var blocker) && BoardFacts.IsOpen(blocker)))
            .ToList();
    }

    /// <summary>0.x's /api/config: name, stages, entityTypes, commands, with 0.x's defaults where missing, and knowledgeBase.</summary>
    public static JsonObject Config(Board p)
    {
        var merged = new BoardConfig(p).Merged;
        return new JsonObject
        {
            ["name"] = p.Name,
            ["stages"] = merged["stages"]?.DeepClone(),
            ["entityTypes"] = merged["entityTypes"]?.DeepClone(),
            ["commands"] = merged["commands"]?.DeepClone() ?? new JsonObject(),
            ["claimTtlHours"] = merged["claimTtlHours"]?.DeepClone(),
            // Not in 0.x's /api/config: the 1.x CLI runs the knowledge-base queries itself (DD-017).
            ["knowledgeBase"] = merged["knowledgeBase"]?.DeepClone(),
        };
    }
}
