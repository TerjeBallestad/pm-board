using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using PmBoard.Api.Data;

namespace PmBoard.Api.Boards;

/// <summary>
/// Questions to Terje (DD-043, opinion 6), and needs you: what waits for him. A question is on one
/// record, skips triage, and stays open until it is answered. Not 0.x.
/// </summary>
public static partial class QuestionRoutes
{
    public static void MapQuestionRoutes(this RouteGroupBuilder g)
    {
        g.MapPost("/questions", (string slug, HttpRequest req, BoardDb db) => Write.Run(req, db, slug, Ask));
        g.MapGet("/questions", List);
        g.MapGet("/questions/{key}", One);
        g.MapPost("/questions/{key}/answer", (string slug, string key, HttpRequest req, BoardDb db) => Write.Run(req, db, slug, w => Answer(w, key)));
        g.MapGet("/needs", Needs);
    }

    private static async Task<IResult> Ask(Write w)
    {
        if (w.Unknown("a question", "on", "text") is { } unknown) return unknown;
        if (!Js.Truthy(w.Body["on"])) return Write.Error(400, "on required: the record the question is about");
        if (!Js.Truthy(w.Body["text"])) return Write.Error(400, "text required");
        var on = Js.Text(w.Body["on"])!.ToUpper();
        var r = await w.Db.Records.SingleOrDefaultAsync(x => x.BoardId == w.Board.Id && x.Key == on && x.ArchivedAt == null);
        if (r is null) return Write.Error(404, $"{on} is not a record on this board");
        var (key, _) = await w.NextKey("Q");
        var q = new Question
        {
            Id = Guid.CreateVersion7(),
            BoardId = w.Board.Id,
            Key = key,
            RecordId = r.Id,
            Text = Js.Text(w.Body["text"])!.Trim(),
            Author = w.UserName,
            CreatedAt = w.Now,
        };
        w.Db.Questions.Add(q);
        return Write.Json(Shape(q, r), 201);
    }

    /// <summary>
    /// Closes a question. The key is the question's, or a record's when that record has exactly one
    /// open question. The answer goes on the record too, as a comment (a task: a progress note), so
    /// the agent that asked reads it with pm get.
    /// </summary>
    private static async Task<IResult> Answer(Write w, string key)
    {
        if (w.Unknown("an answer", "text") is { } unknown) return unknown;
        if (!Js.Truthy(w.Body["text"])) return Write.Error(400, "text required");
        key = key.ToUpper();
        Question? q;
        if (QuestionKey().IsMatch(key))
        {
            q = await LockQuestion(w, key);
            if (q is null) return ReadRoutes.NotFound();
            if (q.AnsweredAt is not null) return Write.Error(409, $"{q.Key} is already answered");
        }
        else
        {
            var r = await w.Db.Records.AsNoTracking().SingleOrDefaultAsync(x => x.BoardId == w.Board.Id && x.Key == key && x.ArchivedAt == null);
            if (r is null) return ReadRoutes.NotFound();
            var open = await w.Db.Questions.AsNoTracking().Where(x => x.RecordId == r.Id && x.AnsweredAt == null).OrderBy(x => x.Key).Select(x => x.Key).ToListAsync();
            if (open.Count == 0) return Write.Error(404, $"{key} has no open question");
            if (open.Count > 1) return Write.Error(409, $"{key} has {open.Count} open questions ({string.Join(", ", open)}): answer one by its id");
            q = await LockQuestion(w, open[0]);
        }
        var record = await w.Db.Records.SingleAsync(x => x.Id == q!.RecordId);
        q!.Answer = Js.Text(w.Body["text"])!.Trim();
        q.AnsweredBy = w.UserName;
        q.AnsweredAt = w.Now;

        var note = $"Answer to {q.Key} ({q.Text}): {q.Answer}";
        if (record.Kind == RecordKind.Task)
        {
            await w.AddComment(record, CommentKind.Progress, null, note);
        }
        else if (record.Kind != RecordKind.Milestone)
        {
            await w.AddComment(record, CommentKind.Comment, w.UserName, note);
            if (record.Kind != RecordKind.Sprint) record.UpdatedAt = w.Now;
        }
        return Write.Json(Shape(q, record));
    }

    /// <summary>Questions, oldest first: open ones, or ?all=true for every one; ?on=KEY for one record's.</summary>
    private static async Task<IResult> List(string slug, BoardDb db, string? all, string? on)
    {
        if (await ReadRoutes.Board(db, slug) is not { } board) return ReadRoutes.NotFound();
        var q = db.Questions.AsNoTracking().Where(x => x.BoardId == board.Id);
        if (all != "true") q = q.Where(x => x.AnsweredAt == null);
        if (on is not null) q = q.Where(x => db.Records.Any(r => r.Id == x.RecordId && r.Key == on.ToUpper()));
        return Results.Json(await Shaped(db, await q.OrderBy(x => x.CreatedAt).ThenBy(x => x.Key).ToListAsync()));
    }

    private static async Task<IResult> One(string slug, string key, BoardDb db)
    {
        if (await ReadRoutes.Board(db, slug) is not { } board) return ReadRoutes.NotFound();
        var q = await db.Questions.AsNoTracking().SingleOrDefaultAsync(x => x.BoardId == board.Id && x.Key == key.ToUpper());
        return q is null ? ReadRoutes.NotFound() : Results.Json((await Shaped(db, [q]))[0]);
    }

    /// <summary>
    /// What waits for Terje, for daily planning: open questions, urgent open items, next up, the
    /// backlog against its cap, and how many captures wait in the heap.
    /// </summary>
    private static async Task<IResult> Needs(string slug, BoardDb db)
    {
        if (await ReadRoutes.Board(db, slug) is not { } board) return ReadRoutes.NotFound();
        var facts = await BoardFacts.Load(db, board);
        var open = await db.Questions.AsNoTracking().Where(x => x.BoardId == board.Id && x.AnsweredAt == null).OrderBy(x => x.CreatedAt).ThenBy(x => x.Key).ToListAsync();
        var live = (await ReadRoutes.Live(db, board, RecordKind.Item).Where(r => r.Stage != "done").ToListAsync())
            .OrderBy(r => r.Key, StringComparer.Ordinal)
            .ToList();
        return Results.Json(
            new JsonObject
            {
                ["questions"] = await Shaped(db, open),
                // The rule of BoardFacts.NeedsYou: urgent and still open (backlog or active). A closed
                // item is resolved, as a done one is, though State reads only "done".
                ["urgent"] = new JsonArray(
                    live.Where(r => r.Stage != "closed" && BoardFacts.Urgent(r) && facts.State(r) is ItemState.Backlog or ItemState.Active)
                        .Select(r => (JsonNode)TriageRoutes.Compact(r, facts))
                        .ToArray()
                ),
                ["nextUp"] = TriageRoutes.NextUp(live),
                ["backlog"] = BoardFacts.Backlog(live.Count(facts.InBacklog)),
                ["heap"] = await db.Captures.CountAsync(c => c.BoardId == board.Id && c.ResolvedAt == null),
            }
        );
    }

    private static async Task<JsonArray> Shaped(BoardDb db, List<Question> qs)
    {
        var ids = qs.Select(q => q.RecordId).Distinct().ToList();
        var records = await db.Records.AsNoTracking().Where(r => ids.Contains(r.Id)).ToDictionaryAsync(r => r.Id);
        return new JsonArray(qs.Select(q => (JsonNode)Shape(q, records[q.RecordId])).ToArray());
    }

    public static JsonObject Shape(Question q, Record on)
    {
        var o = new JsonObject
        {
            ["id"] = q.Key,
            ["on"] = on.Key,
            ["onTitle"] = on.Title,
            ["text"] = q.Text,
            ["author"] = q.Author,
            ["createdAt"] = V0Json.Time(q.CreatedAt),
        };
        if (q.AnsweredAt is { } at)
        {
            o["answer"] = q.Answer;
            o["answeredBy"] = q.AnsweredBy;
            o["answeredAt"] = V0Json.Time(at);
        }
        return o;
    }

    private static async Task<Question?> LockQuestion(Write w, string key) =>
        (await w.Db.Questions.FromSql($"SELECT * FROM questions WHERE board_id = {w.Board.Id} AND key = {key} FOR UPDATE").AsAsyncEnumerable().ToListAsync())
            .SingleOrDefault();

    [GeneratedRegex(@"^Q-\d+$")]
    private static partial Regex QuestionKey();
}
