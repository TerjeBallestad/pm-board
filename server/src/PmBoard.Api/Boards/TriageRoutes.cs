using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.EntityFrameworkCore;
using PmBoard.Api.Data;

namespace PmBoard.Api.Boards;

/// <summary>
/// The triage heap and triage itself (DD-043, opinions 3 to 5 and 7): working agents add captures,
/// a triage agent lists the heap with what it needs to dedupe, and resolves each capture into an
/// item, a comment, a task change or nothing. Not 0.x: 0.x had no heap.
/// </summary>
public static class TriageRoutes
{
    /// <summary>How far back triage sees archived items, to bring one back when a capture matches it.</summary>
    public const int RecentArchiveDays = 60;

    /// <summary>Next up holds at most this many items (DD-043, TERM-009).</summary>
    public const int NextUpMax = 5;

    private static readonly string[] CaptureFields = ["text", "repo", "branch", "session", "planId", "taskId"];
    private static readonly string[] ResolveFields = ["id", "as", "title", "type", "priority", "labels", "body", "exploring", "taskId", "on", "text", "reason"];

    public static void MapTriageRoutes(this RouteGroupBuilder g)
    {
        g.MapPost("/captures", (string slug, HttpRequest req, BoardDb db) => Write.Run(req, db, slug, Add));
        g.MapGet("/captures", Heap);
        g.MapGet("/captures/{key}", One);
        g.MapPost("/captures/{key}/resolve", (string slug, string key, HttpRequest req, BoardDb db) => Write.Run(req, db, slug, w => ResolveOne(w, key)));
        g.MapGet("/triage", Overview).RequireRateLimiting(HeavyReads.Policy);
        g.MapPost("/triage", (string slug, HttpRequest req, BoardDb db) => Write.Run(req, db, slug, Apply));
        g.MapPost("/items/expire", (string slug, HttpRequest req, BoardDb db) => Write.Run(req, db, slug, Expire));
    }

    // --- captures ---

    private static async Task<IResult> Add(Write w)
    {
        if (w.Unknown("a capture", CaptureFields) is { } unknown) return unknown;
        var text = Js.Truthy(w.Body["text"]) ? Js.Text(w.Body["text"])!.Trim() : "";
        if (text.Length == 0) return Write.Error(400, "text required");
        var (key, _) = await w.NextKey("CAP");
        var c = new Capture
        {
            Id = Guid.CreateVersion7(),
            BoardId = w.Board.Id,
            Key = key,
            Text = text,
            Repo = Opt(w.Body["repo"]),
            Branch = Opt(w.Body["branch"]),
            Session = Opt(w.Body["session"]),
            PlanKey = Opt(w.Body["planId"]),
            TaskKey = Opt(w.Body["taskId"]),
            Author = w.UserName,
            CreatedAt = w.Now,
        };
        w.Db.Captures.Add(c);
        return Write.Json(Shape(c), 201);
    }

    /// <summary>The heap, oldest first. ?all=true adds the resolved captures.</summary>
    private static async Task<IResult> Heap(string slug, BoardDb db, string? all)
    {
        if (await ReadRoutes.Board(db, slug) is not { } board) return ReadRoutes.NotFound();
        var q = db.Captures.AsNoTracking().Where(c => c.BoardId == board.Id);
        if (all != "true") q = q.Where(c => c.ResolvedAt == null);
        var rows = await q.OrderBy(c => c.CreatedAt).ThenBy(c => c.Key).ToListAsync();
        return Results.Json(new JsonArray(rows.Select(c => (JsonNode)Shape(c)).ToArray()));
    }

    private static async Task<IResult> One(string slug, string key, BoardDb db)
    {
        if (await ReadRoutes.Board(db, slug) is not { } board) return ReadRoutes.NotFound();
        var c = await db.Captures.AsNoTracking().SingleOrDefaultAsync(c => c.BoardId == board.Id && c.Key == key.ToUpper());
        return c is null ? ReadRoutes.NotFound() : Results.Json(Shape(c));
    }

    public static JsonObject Shape(Capture c)
    {
        var o = new JsonObject { ["id"] = c.Key, ["text"] = c.Text };
        Put(o, "repo", c.Repo);
        Put(o, "branch", c.Branch);
        Put(o, "session", c.Session);
        Put(o, "planId", c.PlanKey);
        Put(o, "taskId", c.TaskKey);
        Put(o, "author", c.Author);
        o["createdAt"] = V0Json.Time(c.CreatedAt);
        if (c.ResolvedAt is { } at)
        {
            o["resolvedAt"] = V0Json.Time(at);
            Put(o, "resolvedBy", c.ResolvedBy);
            o["outcome"] = c.Outcome;
            Put(o, "target", c.TargetKey);
            Put(o, "reason", c.Reason);
        }
        return o;
    }

    // --- resolve ---

    /// <summary>A refusal inside a resolve, with its status, so a batch can name the entry.</summary>
    private sealed record Refusal(int Status, string Message);

    private static async Task<IResult> ResolveOne(Write w, string key)
    {
        if (w.Unknown("a resolve", ResolveFields.Where(f => f != "id").ToArray()) is { } unknown) return unknown;
        var (result, refusal) = await Resolve(w, key, w.Body, []);
        return refusal is not null ? Write.Error(refusal.Status, refusal.Message) : Write.Json(result!);
    }

    /// <summary>
    /// One capture to what it became:
    /// item (title, and type, priority, labels, body, exploring, taskId), comment (on, text),
    /// task (on a TASK: a progress note, text; on a PLAN: a new task, title) or drop (reason).
    /// The text of a comment, note or item body is the capture's own unless given. `on` may name an
    /// earlier capture: it means the record that capture became.
    /// </summary>
    private static async Task<(JsonObject? Result, Refusal? Refusal)> Resolve(Write w, string key, JsonObject e, Dictionary<string, string> became)
    {
        var c = (
            await w.Db.Captures.FromSql($"SELECT * FROM captures WHERE board_id = {w.Board.Id} AND key = {key.ToUpper()} FOR UPDATE")
                .AsAsyncEnumerable()
                .ToListAsync()
        ).SingleOrDefault();
        if (c is null) return (null, new(404, $"{key} is not a capture on this board"));
        if (c.ResolvedAt is not null) return (null, new(409, $"{c.Key} is already resolved: {c.Outcome}{(c.TargetKey is null ? "" : " " + c.TargetKey)}"));
        // `on` may name a capture resolved before (in this run or earlier): the record it became.
        if (Js.Truthy(e["on"]) && Js.Text(e["on"])!.ToUpper() is var onKey && onKey.StartsWith("CAP-", StringComparison.Ordinal))
        {
            var earlier = became.TryGetValue(onKey, out var k) ? null
                : await w.Db.Captures.AsNoTracking().SingleOrDefaultAsync(x => x.BoardId == w.Board.Id && x.Key == onKey);
            var to = k ?? earlier?.TargetKey;
            if (to is null)
            {
                return (null, new(400, earlier?.Outcome == CaptureOutcome.Drop
                    ? $"{onKey} was dropped: it became no record"
                    : $"{onKey} became no record yet: resolve it first, earlier in the run"));
            }
            e = e.DeepClone().AsObject();
            e["on"] = to;
        }
        var outcome = Js.Text(e["as"]);
        var text = Js.Truthy(e["text"]) ? Js.Text(e["text"])! : c.Text;
        var result = new JsonObject { ["id"] = c.Key, ["outcome"] = outcome };
        string? target = null;
        string? reason = null;

        switch (outcome)
        {
            case CaptureOutcome.Item:
            {
                var b = new JsonObject();
                foreach (var name in new[] { "title", "type", "priority", "labels", "body", "exploring", "taskId" })
                {
                    if (e.ContainsKey(name)) b[name] = e[name]?.DeepClone();
                }
                if (!b.ContainsKey("body")) b["body"] = c.Text;
                var (item, error) = await ItemWrites.NewItem(w, b);
                if (error is not null) return (null, Unpack(error));
                target = item!.Key;
                result["title"] = item.Title;
                break;
            }
            case CaptureOutcome.Comment:
            {
                if (!Js.Truthy(e["on"])) return (null, new(400, "comment needs on: the record it goes on"));
                var on = Js.Text(e["on"])!.ToUpper();
                var r = await LockForComment(w, on);
                if (r is null) return (null, new(404, $"{on} is not an item, design, plan or project on this board (a task takes as: task)"));
                if (r.ArchivedAt is not null)
                {
                    // A capture that matches an archived item brings it back (DD-043, opinion 7).
                    r.ArchivedAt = null;
                    result["restored"] = true;
                }
                await w.AddComment(r, CommentKind.Comment, c.Session ?? c.Author ?? w.UserName, text);
                if (r.Kind != RecordKind.Sprint) r.UpdatedAt = w.Now;
                target = r.Key;
                break;
            }
            case CaptureOutcome.Task:
            {
                if (!Js.Truthy(e["on"])) return (null, new(400, "task needs on: a TASK for a progress note, or a PLAN for a new task"));
                var on = Js.Text(e["on"])!.ToUpper();
                if (await w.Lock(RecordKind.Plan, on) is { } plan)
                {
                    if (!Js.Truthy(e["title"])) return (null, new(400, "a new task needs a title"));
                    var task = new JsonObject { ["title"] = Js.Text(e["title"]), ["description"] = text };
                    var (added, _, error) = await PlanWrites.Append(w, plan, new JsonArray(task));
                    if (error is not null) return (null, Unpack(error));
                    target = (string)added[0]!["id"]!;
                    result["change"] = "new-task";
                    result["plan"] = plan.Key;
                    break;
                }
                var t = await w.Db.Records.SingleOrDefaultAsync(r => r.BoardId == w.Board.Id && r.Kind == RecordKind.Task && r.Key == on && r.ArchivedAt == null);
                if (t is null) return (null, new(404, $"{on} is not a task or plan on this board"));
                var parent = await w.Db.Records.SingleAsync(p => p.Id == t.ParentId);
                await w.Lock(RecordKind.Plan, parent.Key);
                await w.AddComment(t, CommentKind.Progress, null, text);
                parent.UpdatedAt = w.Now;
                target = t.Key;
                result["change"] = "note";
                result["plan"] = parent.Key;
                break;
            }
            case CaptureOutcome.Drop:
                if (!Js.Truthy(e["reason"])) return (null, new(400, "drop needs a reason"));
                reason = Js.Text(e["reason"]);
                break;
            default:
                return (null, new(400, $"as must be one of: {string.Join(", ", CaptureOutcome.All)}"));
        }

        c.ResolvedAt = w.Now;
        c.ResolvedBy = w.UserName;
        c.Outcome = outcome;
        c.TargetKey = target;
        c.Reason = reason;
        if (target is not null) result["target"] = target;
        if (reason is not null) result["reason"] = reason;
        return (result, null);
    }

    /// <summary>A record that takes comments, locked: a live design, plan or project, or an item live or archived.</summary>
    private static async Task<Record?> LockForComment(Write w, string key) =>
        (
            await w.Db.Records.FromSql(
                    $"""
                    SELECT * FROM records WHERE board_id = {w.Board.Id} AND key = {key}
                      AND (kind = 'item' OR (kind IN ('design', 'plan', 'sprint') AND archived_at IS NULL)) FOR UPDATE
                    """
                )
                .AsAsyncEnumerable()
                .ToListAsync()
        ).SingleOrDefault();

    private static Refusal Unpack(IResult r) =>
        new(
            (r as IStatusCodeHttpResult)?.StatusCode ?? 400,
            (r as IValueHttpResult)?.Value is JsonObject o && Js.Truthy(o["error"]) ? Js.Str(o["error"]) + Details(o) : "refused"
        );

    private static string Details(JsonObject o) =>
        o["details"] is JsonArray d ? ": " + string.Join("; ", d.Select(x => Js.Str(x))) : "";

    /// <summary>
    /// A triage run's results in one transaction: {resolve: [{id, as, ...}], nextUp: [{id, reason}]}.
    /// Any refusal rolls back the whole run and names the entry, so a run is applied whole or not at
    /// all. A nextUp id may name a capture of this run: it means the item that capture became.
    /// </summary>
    private static async Task<IResult> Apply(Write w)
    {
        if (w.Unknown("a triage run", "resolve", "nextUp") is { } unknown) return unknown;
        var resolved = new JsonArray();
        var became = new Dictionary<string, string>(StringComparer.Ordinal);
        if (w.Body["resolve"] is { } list)
        {
            if (list is not JsonArray entries) return Write.Error(400, "resolve must be a list");
            for (var i = 0; i < entries.Count; i++)
            {
                if (entries[i] is not JsonObject e || !Js.Truthy(e["id"])) return Write.Error(400, $"resolve[{i}]: id required");
                var id = Js.Text(e["id"])!;
                var bad = e.Select(kv => kv.Key).Where(k => !ResolveFields.Contains(k)).ToList();
                if (bad.Count > 0) return Write.Error(400, $"resolve[{i}] ({id}): unknown field {string.Join(", ", bad)}. Allowed: {string.Join(", ", ResolveFields)}");
                var (result, refusal) = await Resolve(w, id, e, became);
                if (refusal is not null) return Write.Error(refusal.Status, $"resolve[{i}] ({id}): {refusal.Message}");
                resolved.Add(result);
                if (result!["target"] is { } t) became[id.ToUpper()] = (string)t!;
                await w.Save();
            }
        }
        var answer = new JsonObject { ["resolved"] = resolved };
        if (w.Body["nextUp"] is { } next)
        {
            var (picked, error) = await SetNextUp(w, next, became);
            if (error is not null) return error;
            answer["nextUp"] = picked;
        }
        answer["heap"] = await w.Db.Captures.CountAsync(c => c.BoardId == w.Board.Id && c.ResolvedAt == null);
        return Write.Json(answer);
    }

    /// <summary>Replaces next up: each item's fields.nextUp holds {reason, at}; the items not named lose it.</summary>
    private static async Task<(JsonArray? Picked, IResult? Error)> SetNextUp(Write w, JsonNode next, Dictionary<string, string> became)
    {
        if (next is not JsonArray picks) return (null, Write.Error(400, "nextUp must be a list of {id, reason}"));
        if (picks.Count > NextUpMax) return (null, Write.Error(400, $"nextUp holds at most {NextUpMax} items"));
        var chosen = new List<(Record Item, string Reason)>();
        for (var i = 0; i < picks.Count; i++)
        {
            if (picks[i] is not JsonObject p || !Js.Truthy(p["id"]) || !Js.Truthy(p["reason"]))
            {
                return (null, Write.Error(400, $"nextUp[{i}]: id and reason required"));
            }
            var id = Js.Text(p["id"])!.ToUpper();
            if (id.StartsWith("CAP-", StringComparison.Ordinal))
            {
                id = became.TryGetValue(id, out var k) ? k
                    : await w.Db.Captures.Where(c => c.BoardId == w.Board.Id && c.Key == id).Select(c => c.TargetKey).SingleOrDefaultAsync() ?? id;
            }
            var item = await w.Lock(RecordKind.Item, id);
            if (item is null || !BoardFacts.IsOpen(item)) return (null, Write.Error(400, $"nextUp[{i}]: {id} is not an open item on this board"));
            if (chosen.Any(x => x.Item.Key == item.Key)) return (null, Write.Error(400, $"nextUp[{i}]: {id} is in the list twice"));
            chosen.Add((item, Js.Text(p["reason"])!));
        }
        var old = await w.Db.Records.FromSql(
                $"SELECT * FROM records WHERE board_id = {w.Board.Id} AND kind = 'item' AND fields -> 'nextUp' IS NOT NULL FOR UPDATE"
            )
            .AsAsyncEnumerable()
            .ToListAsync();
        foreach (var r in old.Where(r => chosen.All(x => x.Item.Id != r.Id)))
        {
            var f = Write.Fields(r);
            f.Remove("nextUp");
            Write.SetFields(r, f);
        }
        var picked = new JsonArray();
        foreach (var (item, reason) in chosen)
        {
            var f = Write.Fields(item);
            f["nextUp"] = new JsonObject { ["reason"] = reason, ["at"] = V0Json.Time(w.Now) };
            Write.SetFields(item, f);
            picked.Add(new JsonObject { ["id"] = item.Key, ["title"] = item.Title, ["reason"] = reason });
        }
        return (picked, null);
    }

    // --- what triage reads ---

    /// <summary>
    /// What a triage agent needs in one read: the heap, the open items to dedupe against (compact),
    /// the items archived in the last 60 days (a capture that matches one brings it back), next up,
    /// and the backlog count against the cap. Decisions and terms are left out: they are not backlog work.
    /// </summary>
    private static async Task<IResult> Overview(string slug, BoardDb db)
    {
        if (await ReadRoutes.Board(db, slug) is not { } board) return ReadRoutes.NotFound();
        var facts = await BoardFacts.Load(db, board);
        var heap = await db.Captures.AsNoTracking().Where(c => c.BoardId == board.Id && c.ResolvedAt == null).OrderBy(c => c.CreatedAt).ThenBy(c => c.Key).ToListAsync();
        var live = (await ReadRoutes.Live(db, board, RecordKind.Item).WithoutBody().ToListAsync())
            .Where(r => BoardFacts.IsOpen(r) && !facts.IsPermanent(r))
            .OrderBy(r => r.Key, StringComparer.Ordinal)
            .ToList();
        var since = DateTimeOffset.UtcNow.AddDays(-RecentArchiveDays);
        var archived = (await db.Records.AsNoTracking()
                .Where(r => r.BoardId == board.Id && r.Kind == RecordKind.Item && r.ArchivedAt != null && r.ArchivedAt > since)
                .WithoutBody()
                .ToListAsync())
            .Where(r => !facts.IsPermanent(r))
            .OrderBy(r => r.Key, StringComparer.Ordinal)
            .ToList();
        return Results.Json(
            new JsonObject
            {
                ["captures"] = new JsonArray(heap.Select(c => (JsonNode)Shape(c)).ToArray()),
                ["backlog"] = BoardFacts.Backlog(live.Count(facts.InBacklog)),
                ["open"] = new JsonArray(live.Select(r => (JsonNode)Compact(r, facts)).ToArray()),
                ["archived"] = new JsonArray(archived.Select(r => (JsonNode)Compact(r, facts)).ToArray()),
                ["nextUp"] = NextUp(live),
            }
        );
    }

    /// <summary>An item in one small object: what triage and needs you show of it.</summary>
    public static JsonObject Compact(Record r, BoardFacts facts)
    {
        var f = r.Fields.RootElement;
        var o = new JsonObject { ["id"] = r.Key, ["type"] = r.Type, ["title"] = r.Title, ["state"] = facts.State(r) };
        if (r.Priority is not null) o["priority"] = r.Priority;
        if (f.TryGetProperty("labels", out var labels) && labels.ValueKind == JsonValueKind.Array) o["labels"] = JsonNode.Parse(labels.GetRawText());
        if (BoardFacts.Exploring(r)) o["exploring"] = true;
        if (BoardFacts.IsOpen(r) && facts.ActivePlan(r) is { } plan) o["plan"] = plan;
        if ((r.UpdatedAt ?? r.CreatedAt) is { } at) o["updatedAt"] = V0Json.Time(at);
        if (r.ArchivedAt is { } gone) o["archivedAt"] = V0Json.Time(gone);
        return o;
    }

    /// <summary>The open items with a next-up reason, as {id, title, reason}. A resolved item (done or
    /// closed) keeps a stale pick in its fields, and does not show.</summary>
    public static JsonArray NextUp(IEnumerable<Record> items) =>
        new(
            items
                .Where(BoardFacts.IsOpen)
                .Select(r => (r, n: r.Fields.RootElement.TryGetProperty("nextUp", out var n) ? n : default))
                .Where(x => x.n.ValueKind == JsonValueKind.Object)
                .OrderBy(x => x.r.Key, StringComparer.Ordinal)
                .Select(x => (JsonNode)new JsonObject
                {
                    ["id"] = x.r.Key,
                    ["title"] = x.r.Title,
                    ["reason"] = x.n.TryGetProperty("reason", out var why) ? why.GetString() : null,
                })
                .ToArray()
        );

    // --- expiry ---

    /// <summary>
    /// Archives the backlog items nobody touched for 14 days (DD-043, opinion 7), and exploring items
    /// nobody touched for 60: {dryRun, days}. Items in an open plan task, items that wait for Terje,
    /// items in next up, decisions and terms stay. Answers what it archived (or would) and the backlog count after it.
    /// </summary>
    private static async Task<IResult> Expire(Write w)
    {
        if (w.Unknown("an expiry", "dryRun", "days") is { } unknown) return unknown;
        var dryRun = w.Body.ContainsKey("dryRun") ? ItemExtras.Flag(w.Body["dryRun"]) : false;
        if (dryRun is null) return Write.Error(400, "dryRun must be true or false");
        var days = (double)BoardFacts.ExpiryDays;
        if (w.Body["days"] is { } d)
        {
            if (d.GetValueKind() != JsonValueKind.Number || Js.Num(d) is var n && (n < 1 || double.IsNaN(n))) return Write.Error(400, "days must be a number of at least 1");
            days = Js.Num(d);
        }
        var facts = await BoardFacts.Load(w.Db, w.Board);
        var live = await ReadRoutes.Live(w.Db, w.Board, RecordKind.Item).ToListAsync();
        var expiring = live.Where(r => facts.Expires(r, w.Now, days)).OrderBy(r => r.Key, StringComparer.Ordinal).ToList();
        if (dryRun == false)
        {
            // Lock each one and look again: a comment or patch since the read above touched it.
            var still = new List<Record>();
            foreach (var r in expiring)
            {
                if (await w.Lock(RecordKind.Item, r.Key) is { } locked && facts.Expires(locked, w.Now, days)) still.Add(locked);
            }
            expiring = still;
            await ItemWrites.ArchiveKeys(w, expiring.Select(r => r.Key));
        }
        var keys = expiring.Select(r => r.Key).ToHashSet();
        return Write.Json(
            new JsonObject
            {
                ["dryRun"] = dryRun,
                ["days"] = days,
                ["archived"] = expiring.Count,
                ["items"] = new JsonArray(expiring.Select(r => (JsonNode)Compact(r, facts)).ToArray()),
                ["backlog"] = BoardFacts.Backlog(live.Count(r => !keys.Contains(r.Key) && facts.InBacklog(r))),
            }
        );
    }

    private static string? Opt(JsonNode? n) => Js.Truthy(n) ? Js.Text(n)!.Trim() : null;

    private static void Put(JsonObject o, string name, string? value)
    {
        if (value is not null) o[name] = value;
    }
}
