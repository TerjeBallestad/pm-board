namespace PmBoard.Api.Data;

public static class CaptureOutcome
{
    /// <summary>A new item.</summary>
    public const string Item = "item";

    /// <summary>A comment on a record that exists (an archived item comes back).</summary>
    public const string Comment = "comment";

    /// <summary>A progress note on a task, or a new task in a plan.</summary>
    public const string Task = "task";

    /// <summary>Nothing, with a reason.</summary>
    public const string Drop = "drop";

    public static readonly string[] All = [Item, Comment, Task, Drop];
}

/// <summary>
/// A raw entry in a board's triage heap (DD-043, TERM-005). A working agent adds it with
/// `pm capture`; triage turns it into a record or drops it. Captures are not records: no read route
/// of the board's records shows them.
/// </summary>
public class Capture
{
    public Guid Id { get; set; }
    public Guid BoardId { get; set; }

    /// <summary>CAP-001, from id_counters. Unique in the board.</summary>
    public required string Key { get; set; }
    public required string Text { get; set; }

    /// <summary>Where the agent was: the git repo, its branch, the session's label, and the plan and task it worked on.</summary>
    public string? Repo { get; set; }
    public string? Branch { get; set; }
    public string? Session { get; set; }
    public string? PlanKey { get; set; }
    public string? TaskKey { get; set; }

    /// <summary>The token's user.</summary>
    public string? Author { get; set; }
    public DateTimeOffset CreatedAt { get; set; }

    /// <summary>Null while the capture is in the heap.</summary>
    public DateTimeOffset? ResolvedAt { get; set; }
    public string? ResolvedBy { get; set; }

    /// <summary>item, comment, task or drop (CaptureOutcome).</summary>
    public string? Outcome { get; set; }

    /// <summary>The key it became or went to: the new item, the record commented on, the task or plan.</summary>
    public string? TargetKey { get; set; }

    /// <summary>Why it was dropped.</summary>
    public string? Reason { get; set; }
}
