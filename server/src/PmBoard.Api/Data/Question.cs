namespace PmBoard.Api.Data;

/// <summary>
/// A question to Terje on a record (DD-043, opinion 6). `pm ask` adds it; it skips triage and stays
/// in needs you until `pm answer` closes it.
/// </summary>
public class Question
{
    public Guid Id { get; set; }
    public Guid BoardId { get; set; }

    /// <summary>Q-001, from id_counters. Unique in the board.</summary>
    public required string Key { get; set; }

    /// <summary>The record it is about: an item, plan, task, design or project.</summary>
    public Guid RecordId { get; set; }
    public required string Text { get; set; }
    public string? Author { get; set; }
    public DateTimeOffset CreatedAt { get; set; }

    /// <summary>Null while the question is open.</summary>
    public string? Answer { get; set; }
    public string? AnsweredBy { get; set; }
    public DateTimeOffset? AnsweredAt { get; set; }
}
