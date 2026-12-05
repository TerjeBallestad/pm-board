using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using PmBoard.Api.Data;

namespace PmBoard.Api.Boards;

/// <summary>An item's state, derived from facts on the board, never set by hand (DD-043, opinion 8).</summary>
public static class ItemState
{
    /// <summary>Open, and in no open plan task.</summary>
    public const string Backlog = "backlog";

    /// <summary>Linked to an open task of an open plan.</summary>
    public const string Active = "active";
    public const string Done = "done";
    public const string Archived = "archived";

    public static readonly string[] All = [Backlog, Active, Done, Archived];
}

/// <summary>
/// What the derived states of a board's items need, read once: the open plans, their open tasks and
/// the keys those tasks name, the open questions, and the types that never expire. A capture is
/// "captured" until triage resolves it; captures are not items, so they have no state here.
/// </summary>
public sealed partial class BoardFacts
{
    /// <summary>The backlog holds at most this many open issues (DD-043, opinion 7). Triage keeps it; the server reports.</summary>
    public const int BacklogCap = 30;

    /// <summary>An item in no plan that nobody touches for this many days goes to the archive.</summary>
    public const int ExpiryDays = 14;

    /// <summary>An exploring item waits for a grill or probe session longer: it expires after this many days.</summary>
    public const int ExploringExpiryDays = 60;

    private readonly Dictionary<string, string> _openTasks = new(StringComparer.Ordinal);
    private readonly Dictionary<string, string> _named = new(StringComparer.Ordinal);
    private readonly HashSet<string> _openPlans = new(StringComparer.Ordinal);
    private readonly Dictionary<Guid, List<string>> _questions = [];

    /// <summary>Types with sweep: false (decisions and terms): they never expire and are not backlog work.</summary>
    public HashSet<string> Permanent { get; private init; } = [];

    public static async Task<BoardFacts> Load(BoardDb db, Board board)
    {
        var facts = new BoardFacts { Permanent = new BoardConfig(board).NonSweep() };
        var plans = await ReadRoutes.Live(db, board, RecordKind.Plan).Where(p => p.Stage != "done" && p.Stage != "closed").ToListAsync();
        var planIds = plans.Select(p => p.Id).ToList();
        var planKey = plans.ToDictionary(p => p.Id, p => p.Key);
        foreach (var p in plans) facts._openPlans.Add(p.Key);
        var tasks = await db.Records.AsNoTracking()
            .Where(t => t.ParentId != null && planIds.Contains(t.ParentId.Value) && t.Status != "done")
            .OrderBy(t => t.Position)
            .ToListAsync();
        // Plans in key order, tasks in plan order: the first open task that names a key wins, as in the client.
        foreach (var t in tasks.OrderBy(t => planKey[t.ParentId!.Value], StringComparer.Ordinal).ThenBy(t => t.Position))
        {
            var plan = planKey[t.ParentId!.Value];
            facts._openTasks[t.Key] = plan;
            foreach (Match m in KeyPattern().Matches(TaskText(t))) facts._named.TryAdd(m.Value, plan);
        }
        var open = await db.Questions.AsNoTracking().Where(q => q.BoardId == board.Id && q.AnsweredAt == null).OrderBy(q => q.Key).ToListAsync();
        foreach (var q in open)
        {
            if (!facts._questions.TryGetValue(q.RecordId, out var keys)) facts._questions[q.RecordId] = keys = [];
            keys.Add(q.Key);
        }
        return facts;
    }

    /// <summary>
    /// The open plan an item works under, or null. First the item's own link (fields.taskId) to an
    /// open task; then, for data from before the link, an open task whose text names the item's key,
    /// or an open plan in the item's related (the client's activePlanOf).
    /// </summary>
    public string? ActivePlan(Record item)
    {
        var fields = item.Fields.RootElement;
        if (fields.TryGetProperty("taskId", out var link) && link.ValueKind == JsonValueKind.String
            && _openTasks.TryGetValue(link.GetString()!, out var linked))
        {
            return linked;
        }
        if (_named.TryGetValue(item.Key, out var named)) return named;
        if (fields.TryGetProperty("related", out var related) && related.ValueKind == JsonValueKind.Array)
        {
            foreach (var r in related.EnumerateArray())
            {
                if (r.ValueKind == JsonValueKind.String && _openPlans.Contains(r.GetString()!)) return r.GetString();
            }
        }
        return null;
    }

    public string State(Record item) =>
        item.ArchivedAt is not null ? ItemState.Archived
        : item.Stage == "done" ? ItemState.Done
        : ActivePlan(item) is not null ? ItemState.Active
        : ItemState.Backlog;

    /// <summary>The flag set by hand (fields.exploring), or the exploring stage of data from before it.</summary>
    public static bool Exploring(Record item) =>
        item.Fields.RootElement.TryGetProperty("exploring", out var e) && (e.ValueKind == JsonValueKind.True) || item.Stage == "exploring";

    public IReadOnlyList<string> OpenQuestions(Record r) => _questions.TryGetValue(r.Id, out var keys) ? keys : [];

    /// <summary>Urgent: a live app is broken or work is blocked (DD-043, opinion 9). 0.x's critical counts.</summary>
    public static bool Urgent(Record item) => item.Priority?.ToLowerInvariant() is "urgent" or "critical";

    /// <summary>Waits for Terje: an open question on it, or an urgent item that is still open.</summary>
    public bool NeedsYou(Record item) =>
        OpenQuestions(item).Count > 0 || (Urgent(item) && State(item) is ItemState.Backlog or ItemState.Active);

    /// <summary>Counts toward the backlog: open, in no plan, and of a type that expires.</summary>
    public bool InBacklog(Record item) => State(item) == ItemState.Backlog && !IsPermanent(item);

    public bool IsPermanent(Record item) => item.Type is not null && Permanent.Contains(item.Type);

    /// <summary>Picked for next up by triage (fields.nextUp).</summary>
    public static bool InNextUp(Record item) =>
        item.Fields.RootElement.TryGetProperty("nextUp", out var n) && n.ValueKind == JsonValueKind.Object;

    /// <summary>
    /// Goes to the archive when the expiry runs: in the backlog, waiting for nobody, not in next up,
    /// and untouched (updatedAt, or createdAt where it has none) for more than <paramref name="days"/>,
    /// or for more than 60 days when it is exploring (Terje, 5 Dec, on DD-043). Triage's pick is a
    /// touch: picking an item does not change updatedAt, so next up is spared here. An item with no
    /// time at all stays: nothing says how old it is.
    /// </summary>
    public bool Expires(Record item, DateTimeOffset now, double days) =>
        InBacklog(item) && !NeedsYou(item) && !InNextUp(item)
        && (item.UpdatedAt ?? item.CreatedAt) is { } touched
        && now - touched > TimeSpan.FromDays(Exploring(item) ? Math.Max(days, ExploringExpiryDays) : days);

    /// <summary>The derived fields a read adds with ?derived=true: state, plan, exploring, needsYou, questions.</summary>
    public void Decorate(JsonObject o, Record item)
    {
        o["state"] = State(item);
        if (ActivePlan(item) is { } plan && item.ArchivedAt is null && item.Stage != "done") o["plan"] = plan;
        o["exploring"] = Exploring(item);
        o["needsYou"] = NeedsYou(item);
        var questions = OpenQuestions(item);
        if (questions.Count > 0) o["questions"] = new JsonArray(questions.Select(q => (JsonNode)q).ToArray());
    }

    /// <summary>The backlog count against the cap.</summary>
    public static JsonObject Backlog(int count) =>
        new() { ["count"] = count, ["cap"] = BacklogCap, ["over"] = Math.Max(0, count - BacklogCap) };

    private static string TaskText(Record t)
    {
        var f = t.Fields.RootElement;
        string Part(string name) =>
            !f.TryGetProperty(name, out var v) ? ""
            : v.ValueKind == JsonValueKind.String ? v.GetString()!
            : v.ValueKind == JsonValueKind.Array ? string.Join("\n", v.EnumerateArray().Select(x => x.ValueKind == JsonValueKind.String ? x.GetString() : x.GetRawText()))
            : "";
        return string.Join("\n", t.Title, Part("description"), Part("steps"), Part("verification"));
    }

    /// <summary>
    /// Whole keys only: "SB-123" names SB-123, not SB-12. ECMAScript, so \b and \d match as in the
    /// client's activePlanOf: ASCII word characters and digits only.
    /// </summary>
    [GeneratedRegex(@"\b[A-Z]+-\d+\b", RegexOptions.ECMAScript)]
    private static partial Regex KeyPattern();
}
