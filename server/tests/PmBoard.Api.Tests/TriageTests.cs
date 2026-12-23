using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using PmBoard.Api.Data;
using PmBoard.Api.Import;

namespace PmBoard.Api.Tests;

/// <summary>
/// DD-043 on the server: the triage heap, resolving captures, questions and needs you, labels and
/// the exploring flag, the link to a plan task, derived states and the 14-day expiry.
/// </summary>
public class TriageTests(BoardFactory factory) : IClassFixture<BoardFactory>, IAsyncLifetime
{
    private HttpClient _http = null!;

    public async Task InitializeAsync() => _http = await factory.Writer("terje");

    public Task DisposeAsync() => Task.CompletedTask;

    private static string Ago(TimeSpan t) => DateTimeOffset.UtcNow.Subtract(t).ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'");

    /// <summary>
    /// SB-001 fresh, SB-002 named by an open task's text, SB-003 linked to TASK-001 by taskId later,
    /// SB-004 done, SB-005 archived, DD-001 a decision. Times are relative to now, for the expiry.
    /// </summary>
    private async Task<string> Board(string? extraItems = null)
    {
        var slug = "triage-" + Guid.NewGuid().ToString("N")[..8];
        var fresh = Ago(TimeSpan.FromDays(1));
        var dump = JsonNode.Parse(
            $$"""
            {
              "format": "pm-v0-export",
              "board": { "slug": "{{slug}}", "name": "Triage test", "config": {} },
              "items": [
                { "id": "SB-001", "type": "issue", "title": "Fresh", "stage": "inbox", "updatedAt": "{{fresh}}" },
                { "id": "SB-002", "type": "issue", "title": "Named by a task", "stage": "inbox", "updatedAt": "{{fresh}}" },
                { "id": "SB-003", "type": "issue", "title": "Linked later", "stage": "inbox", "updatedAt": "{{fresh}}" },
                { "id": "SB-004", "type": "issue", "title": "Done", "stage": "done", "updatedAt": "{{fresh}}" },
                { "id": "DD-001", "type": "decision", "title": "A decision", "stage": "inbox", "updatedAt": "{{Ago(TimeSpan.FromDays(100))}}" }
                {{extraItems}}
              ],
              "designs": [],
              "plans": [
                { "id": "PLAN-001", "title": "Open plan", "stage": "planned", "tasks": [
                  { "id": "TASK-001", "title": "First", "status": "pending", "description": "Fixes SB-002." },
                  { "id": "TASK-002", "title": "Closed one", "status": "done", "description": "Was SB-001." } ] },
                { "id": "PLAN-002", "title": "Done plan", "stage": "done", "tasks": [ { "id": "TASK-003", "title": "Old", "status": "pending" } ] }
              ],
              "sprints": [ { "id": "SPRINT-001", "name": "P", "status": "active" } ], "milestones": [],
              "archive": { "items": [ { "id": "SB-005", "type": "issue", "title": "Archived once", "stage": "inbox", "archivedAt": "{{Ago(TimeSpan.FromDays(3))}}" } ], "designs": [], "archivedAt": {} },
              "quarantined": [], "sidecarTests": {}, "notRead": [], "attachments": []
            }
            """
        )!;
        using var scope = factory.Services.CreateScope();
        await new V0Importer(scope.ServiceProvider.GetRequiredService<BoardDb>()).ImportAsync(dump);
        return slug;
    }

    private async Task<(HttpStatusCode Status, JsonNode? Body)> Send(HttpMethod method, string path, object? body = null, HttpClient? http = null)
    {
        using var req = new HttpRequestMessage(method, path);
        if (body is not null) req.Content = JsonContent.Create(body);
        var res = await (http ?? _http).SendAsync(req);
        var text = await res.Content.ReadAsStringAsync();
        return (res.StatusCode, text.Length > 0 ? JsonNode.Parse(text) : null);
    }

    private Task<(HttpStatusCode Status, JsonNode? Body)> Get(string path) => Send(HttpMethod.Get, path);

    private Task<(HttpStatusCode Status, JsonNode? Body)> Post(string path, object? body = null) => Send(HttpMethod.Post, path, body ?? new { });

    private static List<string> Ids(JsonNode? list) => list!.AsArray().Select(x => (string)x!["id"]!).ToList();

    // --- captures ---

    [Fact]
    public async Task A_capture_gets_a_key_and_its_context_and_stays_out_of_the_item_lists()
    {
        var slug = await Board();
        var (status, c) = await Post($"/api/boards/{slug}/captures", new { text = "  login button is grey on dark mode  ", repo = "makron", branch = "fix-x", session = "s-1", planId = "PLAN-001", taskId = "TASK-001" });
        Assert.Equal(HttpStatusCode.Created, status);
        Assert.Equal("CAP-001", (string)c!["id"]!);
        Assert.Equal("login button is grey on dark mode", (string)c["text"]!);
        Assert.Equal("terje", (string)c["author"]!);
        Assert.Equal(("makron", "fix-x", "s-1", "PLAN-001", "TASK-001"), ((string)c["repo"]!, (string)c["branch"]!, (string)c["session"]!, (string)c["planId"]!, (string)c["taskId"]!));
        Assert.Equal("CAP-002", (string)(await Post($"/api/boards/{slug}/captures", new { text = "second" })).Body!["id"]!);

        Assert.Equal(["CAP-001", "CAP-002"], Ids((await Get($"/api/boards/{slug}/captures")).Body));
        Assert.Equal("second", (string)(await Get($"/api/boards/{slug}/captures/cap-002")).Body!["text"]!);
        var items = Ids((await Get($"/api/boards/{slug}/items")).Body);
        Assert.DoesNotContain(items, k => k.StartsWith("CAP-"));
        Assert.Equal(new[] { "DD-001", "SB-001", "SB-002", "SB-003", "SB-004" }, items.Order());
    }

    [Fact]
    public async Task A_capture_needs_text_a_known_field_and_a_token()
    {
        var slug = await Board();
        Assert.Equal(HttpStatusCode.BadRequest, (await Post($"/api/boards/{slug}/captures", new { text = "  " })).Status);
        var unknown = await Post($"/api/boards/{slug}/captures", new { text = "x", prio = "high" });
        Assert.Equal(HttpStatusCode.BadRequest, unknown.Status);
        Assert.Contains("\"prio\"", (string)unknown.Body!["error"]!);
        Assert.Equal(HttpStatusCode.Unauthorized, (await Send(HttpMethod.Post, $"/api/boards/{slug}/captures", new { text = "x" }, factory.CreateClient())).Status);
    }

    // --- resolve ---

    [Fact]
    public async Task A_capture_resolved_as_an_item_makes_a_labelled_item_and_leaves_the_heap()
    {
        var slug = await Board();
        await Post($"/api/boards/{slug}/captures", new { text = "the login button is grey\nsteps: open dark mode" });
        var (status, r) = await Post($"/api/boards/{slug}/captures/CAP-001/resolve", new { @as = "item", title = "Login button is grey in dark mode", labels = new[] { "Bug", "polish", "bug" }, priority = "normal" });
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal("SB-006", (string)r!["target"]!);

        var item = (await Get($"/api/boards/{slug}/items/SB-006")).Body!;
        Assert.Equal("Login button is grey in dark mode", (string)item["title"]!);
        Assert.Equal(["bug", "polish"], item["labels"]!.AsArray().Select(x => (string)x!));
        Assert.Equal("normal", (string)item["priority"]!);
        Assert.Equal("the login button is grey\nsteps: open dark mode", (string)item["body"]!);

        Assert.Empty((await Get($"/api/boards/{slug}/captures")).Body!.AsArray());
        var done = (await Get($"/api/boards/{slug}/captures/CAP-001")).Body!;
        Assert.Equal(("item", "SB-006", "terje"), ((string)done["outcome"]!, (string)done["target"]!, (string)done["resolvedBy"]!));
        var again = await Post($"/api/boards/{slug}/captures/CAP-001/resolve", new { @as = "drop", reason = "x" });
        Assert.Equal(HttpStatusCode.Conflict, again.Status);
        Assert.Contains("already resolved: item SB-006", (string)again.Body!["error"]!);
    }

    [Fact]
    public async Task A_capture_that_matches_an_archived_item_brings_it_back_with_a_comment()
    {
        var slug = await Board();
        await Post($"/api/boards/{slug}/captures", new { text = "this broke again", session = "s-9" });
        var (status, r) = await Post($"/api/boards/{slug}/captures/CAP-001/resolve", new { @as = "comment", on = "sb-005" });
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.True((bool)r!["restored"]!);
        var item = (await Get($"/api/boards/{slug}/items/SB-005")).Body!;
        Assert.Null(item["archivedAt"]);
        var comment = item["comments"]!.AsArray().Single()!;
        Assert.Equal(("this broke again", "s-9"), ((string)comment["text"]!, (string)comment["author"]!));
    }

    [Fact]
    public async Task A_capture_resolved_as_a_task_change_adds_a_note_or_a_task()
    {
        var slug = await Board();
        await Post($"/api/boards/{slug}/captures", new { text = "found while on task 1: the cache is cold" });
        await Post($"/api/boards/{slug}/captures", new { text = "the plan also needs a migration step" });
        var note = await Post($"/api/boards/{slug}/captures/CAP-001/resolve", new { @as = "task", on = "TASK-001" });
        Assert.Equal(("TASK-001", "PLAN-001"), ((string)note.Body!["target"]!, (string)note.Body["plan"]!));
        var task = await Post($"/api/boards/{slug}/captures/CAP-002/resolve", new { @as = "task", on = "PLAN-001", title = "Add the migration" });
        Assert.Equal(HttpStatusCode.OK, task.Status);
        Assert.Equal("TASK-004", (string)task.Body!["target"]!);

        var plan = (await Get($"/api/boards/{slug}/plans/PLAN-001")).Body!;
        var tasks = plan["tasks"]!.AsArray();
        Assert.Equal("found while on task 1: the cache is cold", (string)tasks[0]!["progressNotes"]!.AsArray().Single()!["text"]!);
        Assert.Equal(("Add the migration", "the plan also needs a migration step"), ((string)tasks[2]!["title"]!, (string)tasks[2]!["description"]!));
    }

    [Fact]
    public async Task A_comment_on_an_earlier_capture_goes_on_the_item_it_became()
    {
        var slug = await Board();
        await Post($"/api/boards/{slug}/captures", new { text = "export drops the last row" });
        await Post($"/api/boards/{slug}/captures", new { text = "export also drops the header when empty" });
        await Post($"/api/boards/{slug}/captures", new { text = "same again" });
        var (status, run) = await Post($"/api/boards/{slug}/triage", new
        {
            resolve = new object[]
            {
                new { id = "CAP-001", @as = "item", title = "Export drops rows" },
                new { id = "CAP-002", @as = "comment", on = "cap-001" },
            },
        });
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal("SB-006", (string)run!["resolved"]![1]!["target"]!);
        Assert.Equal("export also drops the header when empty", (string)(await Get($"/api/boards/{slug}/items/SB-006")).Body!["comments"]![0]!["text"]!);
        // In a later request, the capture's target still answers.
        Assert.Equal("SB-006", (string)(await Post($"/api/boards/{slug}/captures/CAP-003/resolve", new { @as = "comment", on = "CAP-001" })).Body!["target"]!);
        await Post($"/api/boards/{slug}/captures", new { text = "x" });
        var early = await Post($"/api/boards/{slug}/captures/CAP-004/resolve", new { @as = "comment", on = "CAP-009" });
        Assert.Contains("became no record yet", (string)early.Body!["error"]!);
        await Post($"/api/boards/{slug}/captures", new { text = "y" });
        await Post($"/api/boards/{slug}/captures/CAP-005/resolve", new { @as = "drop", reason = "noise" });
        var dropped = await Post($"/api/boards/{slug}/captures/CAP-004/resolve", new { @as = "comment", on = "CAP-005" });
        Assert.Contains("CAP-005 was dropped", (string)dropped.Body!["error"]!);
    }

    [Theory]
    [InlineData("drop", null, "drop needs a reason")]
    [InlineData("comment", null, "comment needs on")]
    [InlineData("comment", "TASK-001", "a task takes as: task")]
    [InlineData("task", "SB-001", "is not a task or plan")]
    [InlineData("item", null, "title required")]
    [InlineData("file", null, "as must be one of: item, comment, task, drop")]
    public async Task A_resolve_that_lacks_what_its_outcome_needs_is_refused(string outcome, string? on, string message)
    {
        var slug = await Board();
        await Post($"/api/boards/{slug}/captures", new { text = "x" });
        var (status, body) = await Post($"/api/boards/{slug}/captures/CAP-001/resolve", new { @as = outcome, on });
        Assert.True(status is HttpStatusCode.BadRequest or HttpStatusCode.NotFound, $"{status}");
        Assert.Contains(message, (string)body!["error"]!);
        Assert.Single((await Get($"/api/boards/{slug}/captures")).Body!.AsArray());
    }

    [Fact]
    public async Task A_triage_run_applies_whole_or_not_at_all_and_next_up_can_name_a_capture()
    {
        var slug = await Board();
        foreach (var t in new[] { "a", "b", "c" }) await Post($"/api/boards/{slug}/captures", new { text = t });

        var bad = await Post($"/api/boards/{slug}/triage", new
        {
            resolve = new object[] { new { id = "CAP-001", @as = "item", title = "A" }, new { id = "CAP-002", @as = "drop" } },
        });
        Assert.Equal(HttpStatusCode.BadRequest, bad.Status);
        Assert.Equal("resolve[1] (CAP-002): drop needs a reason", (string)bad.Body!["error"]!);
        Assert.Equal(3, (await Get($"/api/boards/{slug}/captures")).Body!.AsArray().Count);
        Assert.Equal(HttpStatusCode.NotFound, (await Get($"/api/boards/{slug}/items/SB-006")).Status);

        var first = await Post($"/api/boards/{slug}/triage", new { nextUp = new[] { new { id = "SB-002", reason = "old pick" } } });
        Assert.Equal(HttpStatusCode.OK, first.Status);

        var (status, run) = await Post($"/api/boards/{slug}/triage", new
        {
            resolve = new object[]
            {
                new { id = "CAP-001", @as = "item", title = "A", labels = "bug,idea" },
                new { id = "CAP-002", @as = "drop", reason = "duplicate of SB-001" },
                new { id = "CAP-003", @as = "comment", on = "SB-001" },
            },
            nextUp = new[] { new { id = "CAP-001", reason = "blocks the demo" }, new { id = "SB-001", reason = "small and ready" } },
        });
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal(0, (int)run!["heap"]!);
        Assert.Equal(["SB-006", "SB-001"], Ids(run["nextUp"]));
        Assert.Equal(["bug", "idea"], (await Get($"/api/boards/{slug}/items/SB-006")).Body!["labels"]!.AsArray().Select(x => (string)x!));

        var needs = (await Get($"/api/boards/{slug}/needs")).Body!;
        Assert.Equal(["SB-001", "SB-006"], Ids(needs["nextUp"]));
        Assert.Equal("blocks the demo", (string)needs["nextUp"]![1]!["reason"]!);
        Assert.Null((await Get($"/api/boards/{slug}/items/SB-002")).Body!["nextUp"]);

        var tooMany = await Post($"/api/boards/{slug}/triage", new { nextUp = Enumerable.Range(1, 6).Select(i => new { id = "SB-001", reason = "x" }) });
        Assert.Contains("at most 5", (string)tooMany.Body!["error"]!);
        Assert.Contains("not an open item", (string)(await Post($"/api/boards/{slug}/triage", new { nextUp = new[] { new { id = "SB-004", reason = "done" } } })).Body!["error"]!);
    }

    [Fact]
    public async Task Triage_reads_the_heap_the_open_items_recent_archive_and_the_backlog_in_one_answer()
    {
        var slug = await Board();
        await Post($"/api/boards/{slug}/captures", new { text = "x" });
        var t = (await Get($"/api/boards/{slug}/triage")).Body!;
        Assert.Equal(["CAP-001"], Ids(t["captures"]));
        // DD-001 is a decision: not backlog work. SB-004 is done.
        Assert.Equal(["SB-001", "SB-002", "SB-003"], Ids(t["open"]));
        Assert.Equal("active", (string)t["open"]![1]!["state"]!);
        Assert.Equal("PLAN-001", (string)t["open"]![1]!["plan"]!);
        Assert.Equal(["SB-005"], Ids(t["archived"]));
        Assert.Equal((2, 30, 0), ((int)t["backlog"]!["count"]!, (int)t["backlog"]!["cap"]!, (int)t["backlog"]!["over"]!));
    }

    // --- questions and needs you ---

    [Fact]
    public async Task A_question_waits_in_needs_you_until_it_is_answered_and_the_answer_lands_on_the_record()
    {
        var slug = await Board();
        var (status, q) = await Post($"/api/boards/{slug}/questions", new { on = "sb-001", text = "Ship with the old icon?" });
        Assert.Equal(HttpStatusCode.Created, status);
        Assert.Equal(("Q-001", "SB-001", "Fresh", "terje"), ((string)q!["id"]!, (string)q["on"]!, (string)q["onTitle"]!, (string)q["author"]!));

        var item = (await Get($"/api/boards/{slug}/items/SB-001?derived=true")).Body!;
        Assert.True((bool)item["needsYou"]!);
        Assert.Equal(["Q-001"], item["questions"]!.AsArray().Select(x => (string)x!));
        Assert.Equal(["Q-001"], Ids((await Get($"/api/boards/{slug}/needs")).Body!["questions"]));

        var (answered, a) = await Post($"/api/boards/{slug}/questions/SB-001/answer", new { text = "Yes, ship it." });
        Assert.Equal(HttpStatusCode.OK, answered);
        Assert.Equal(("Yes, ship it.", "terje"), ((string)a!["answer"]!, (string)a["answeredBy"]!));
        Assert.Empty((await Get($"/api/boards/{slug}/needs")).Body!["questions"]!.AsArray());
        Assert.Single((await Get($"/api/boards/{slug}/questions?all=true")).Body!.AsArray());
        var comment = (await Get($"/api/boards/{slug}/items/SB-001")).Body!["comments"]!.AsArray().Single()!;
        Assert.Equal("Answer to Q-001 (Ship with the old icon?): Yes, ship it.", (string)comment["text"]!);
        Assert.False((bool)(await Get($"/api/boards/{slug}/items/SB-001?derived=true")).Body!["needsYou"]!);
        Assert.Equal(HttpStatusCode.Conflict, (await Post($"/api/boards/{slug}/questions/Q-001/answer", new { text = "again" })).Status);
    }

    [Fact]
    public async Task A_question_on_a_task_is_answered_as_a_progress_note_and_two_open_ones_need_an_id()
    {
        var slug = await Board();
        await Post($"/api/boards/{slug}/questions", new { on = "TASK-001", text = "One?" });
        await Post($"/api/boards/{slug}/questions", new { on = "TASK-001", text = "Two?" });
        var both = await Post($"/api/boards/{slug}/questions/TASK-001/answer", new { text = "x" });
        Assert.Equal(HttpStatusCode.Conflict, both.Status);
        Assert.Contains("Q-001, Q-002", (string)both.Body!["error"]!);
        Assert.Equal(HttpStatusCode.OK, (await Post($"/api/boards/{slug}/questions/Q-002/answer", new { text = "Two." })).Status);
        var notes = (await Get($"/api/boards/{slug}/tasks/TASK-001")).Body!["progressNotes"]!.AsArray();
        Assert.Equal("Answer to Q-002 (Two?): Two.", (string)notes.Single()!["text"]!);
        Assert.Equal(["Q-001"], Ids((await Get($"/api/boards/{slug}/questions?on=TASK-001")).Body));
        Assert.Equal(HttpStatusCode.NotFound, (await Post($"/api/boards/{slug}/questions", new { on = "SB-404", text = "x" })).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await Post($"/api/boards/{slug}/questions/SB-001/answer", new { text = "x" })).Status);
    }

    [Fact]
    public async Task Needs_you_lists_urgent_open_items_and_the_heap_size()
    {
        var slug = await Board();
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/SB-001", new { priority = "urgent" });
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/SB-004", new { priority = "critical" });
        await Post($"/api/boards/{slug}/captures", new { text = "x" });
        var needs = (await Get($"/api/boards/{slug}/needs")).Body!;
        Assert.Equal(["SB-001"], Ids(needs["urgent"]));
        Assert.Equal(1, (int)needs["heap"]!);
    }

    [Fact]
    public async Task Needs_you_and_next_up_leave_out_closed_and_done_items()
    {
        // SB-006 is closed, urgent and still picked; SB-007 is done and still picked.
        var slug = await Board(
            """
            ,
            { "id": "SB-006", "type": "issue", "title": "Closed urgent", "stage": "closed", "priority": "urgent", "nextUp": { "reason": "stale" } },
            { "id": "SB-007", "type": "issue", "title": "Done pick", "stage": "done", "priority": "critical", "nextUp": { "reason": "stale" } },
            { "id": "SB-008", "type": "issue", "title": "Open pick", "stage": "inbox", "nextUp": { "reason": "small and ready" } }
            """
        );
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/SB-001", new { priority = "urgent" });
        var needs = (await Get($"/api/boards/{slug}/needs")).Body!;
        Assert.Equal(["SB-001"], Ids(needs["urgent"]));
        Assert.Equal(["SB-008"], Ids(needs["nextUp"]));
    }

    // --- item fields and derived states ---

    [Fact]
    public async Task Labels_exploring_and_a_task_link_are_set_and_cleared_and_absent_ones_keep_the_shape()
    {
        var slug = await Board();
        var before = (await Get($"/api/boards/{slug}/items/SB-003")).Body!.AsObject();
        Assert.False(before.ContainsKey("labels") || before.ContainsKey("exploring") || before.ContainsKey("taskId"));

        var (status, set) = await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/SB-003", new { labels = "Idea, research", exploring = "true", taskId = "TASK-001" });
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal(["idea", "research"], set!["labels"]!.AsArray().Select(x => (string)x!));
        Assert.True((bool)set["exploring"]!);
        Assert.Equal("TASK-001", (string)set["taskId"]!);

        var cleared = (await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/SB-003", new { labels = "", exploring = false, taskId = (string?)null })).Body!.AsObject();
        Assert.False(cleared.ContainsKey("labels") || cleared.ContainsKey("exploring") || cleared.ContainsKey("taskId"));

        Assert.Contains("not a task", (string)(await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/SB-003", new { taskId = "TASK-404" })).Body!["error"]!);
        Assert.Contains("true or false", (string)(await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/SB-003", new { exploring = "maybe" })).Body!["error"]!);
        Assert.Contains("list of words", (string)(await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/SB-003", new { labels = new[] { 1 } })).Body!["error"]!);
        var created = (await Post($"/api/boards/{slug}/items", new { title = "New", labels = new[] { "bug" } })).Body!;
        Assert.Equal(["bug"], created["labels"]!.AsArray().Select(x => (string)x!));
    }

    [Fact]
    public async Task States_are_derived_from_the_board_and_added_only_when_asked()
    {
        var slug = await Board();
        Assert.Null((await Get($"/api/boards/{slug}/items/SB-001")).Body!["state"]);

        string State(JsonNode items, string key) => (string)items.AsArray().Single(x => (string)x!["id"]! == key)!["state"]!;
        var items = (await Get($"/api/boards/{slug}/items?derived=true")).Body!;
        Assert.Equal("backlog", State(items, "SB-001")); // named only by a done task
        Assert.Equal("active", State(items, "SB-002")); // named by an open task's text
        Assert.Equal("backlog", State(items, "SB-003"));
        Assert.Equal("done", State(items, "SB-004"));

        await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/SB-003", new { taskId = "TASK-001" });
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/SB-001", new { taskId = "TASK-003" }); // a task of a done plan
        Assert.Equal(["SB-002", "SB-003"], Ids((await Get($"/api/boards/{slug}/items?state=active")).Body));
        Assert.Equal("PLAN-001", (string)(await Get($"/api/boards/{slug}/items/SB-003?derived=true")).Body!["plan"]!);
        Assert.Equal(["DD-001", "SB-001"], Ids((await Get($"/api/boards/{slug}/items?state=backlog")).Body));
        Assert.Equal("archived", (string)(await Get($"/api/boards/{slug}/items/archived?derived=true")).Body![0]!["state"]!);
        Assert.Equal(HttpStatusCode.BadRequest, (await Get($"/api/boards/{slug}/items?state=archived")).Status);
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/SB-003", new { labels = "debt" });
        Assert.Equal(["SB-003"], Ids((await Get($"/api/boards/{slug}/items?label=Debt")).Body));
    }

    // --- one set of rules (DD-044, point 7) ---

    [Fact]
    public async Task A_closed_item_is_resolved_everywhere()
    {
        var old = Ago(TimeSpan.FromDays(40));
        var slug = await Board(
            $$"""
            ,
            { "id": "SB-006", "type": "issue", "title": "Closed long ago", "stage": "closed", "updatedAt": "{{old}}" },
            { "id": "SB-007", "type": "issue", "title": "Closed, named by a task", "stage": "closed", "taskId": "TASK-001", "updatedAt": "{{old}}" },
            { "id": "SB-008", "type": "issue", "title": "Waits on a closed one", "stage": "inbox", "blockedBy": ["SB-006"], "updatedAt": "{{Ago(TimeSpan.FromDays(1))}}" }
            """
        );
        var closed = (await Get($"/api/boards/{slug}/items/SB-007?derived=true")).Body!.AsObject();
        Assert.Equal(("done", false), ((string)closed["state"]!, (bool)closed["open"]!));
        Assert.False(closed.ContainsKey("plan") || closed.ContainsKey("column"));
        Assert.Equal(["SB-004", "SB-006", "SB-007"], Ids((await Get($"/api/boards/{slug}/items?state=done")).Body));
        // The backlog: SB-001, SB-003 and SB-008, on both reads that count it.
        Assert.Equal(3, (int)(await Get($"/api/boards/{slug}/needs")).Body!["backlog"]!["count"]!);
        var triage = (await Get($"/api/boards/{slug}/triage")).Body!;
        Assert.Equal(3, (int)triage["backlog"]!["count"]!);
        Assert.Equal(["SB-001", "SB-002", "SB-003", "SB-008"], Ids(triage["open"]));
        // The frontier: a closed item is not on it, and holds no other item back.
        var frontier = Ids((await Get($"/api/boards/{slug}/items?frontier=true")).Body);
        Assert.Contains("SB-008", frontier);
        Assert.DoesNotContain("SB-006", frontier);
        // The expiry takes open items only, and next up holds open items only.
        Assert.Empty((await Post($"/api/boards/{slug}/items/expire", new { dryRun = true })).Body!["items"]!.AsArray());
        var pick = await Post($"/api/boards/{slug}/triage", new { nextUp = new[] { new { id = "SB-006", reason = "r" } } });
        Assert.Contains("SB-006 is not an open item", (string)pick.Body!["error"]!);
    }

    /// <summary>
    /// The write side uses the same rule (CAP-035). Each write here also takes an open item, so the
    /// test sees that the write still does its work.
    /// </summary>
    [Fact]
    public async Task No_write_takes_a_closed_item_for_an_open_one()
    {
        var slug = await Board(
            """
            ,
            { "id": "SB-006", "type": "issue", "title": "Given up", "stage": "closed", "sprintId": "SPRINT-001" },
            { "id": "SB-007", "type": "issue", "title": "Still open", "stage": "inbox", "sprintId": "SPRINT-001" }
            """
        );
        async Task<JsonNode> Item(string key) => (await Get($"/api/boards/{slug}/items/{key}")).Body!;
        var before = (await Item("SB-006")).ToJsonString();

        var claim = await Post($"/api/boards/{slug}/items/SB-006/claim", new { assignee = "a" });
        Assert.Equal(HttpStatusCode.Conflict, claim.Status);
        Assert.Equal("SB-006 is already closed", (string)claim.Body!["error"]!);
        Assert.Equal("SB-004 is already done", (string)(await Post($"/api/boards/{slug}/items/SB-004/claim", new { assignee = "a" })).Body!["error"]!);
        Assert.Equal(HttpStatusCode.OK, (await Post($"/api/boards/{slug}/items/SB-007/claim", new { assignee = "a" })).Status);
        Assert.Equal(before, (await Item("SB-006")).ToJsonString());

        Assert.Equal(HttpStatusCode.Created, (await Post($"/api/boards/{slug}/designs", new { title = "Design", itemIds = new[] { "SB-006", "SB-007" } })).Status);
        Assert.Equal("sdd", (string)(await Item("SB-007"))["stage"]!);
        Assert.Equal(before, (await Item("SB-006")).ToJsonString());

        Assert.Equal(HttpStatusCode.OK, (await Send(HttpMethod.Patch, $"/api/boards/{slug}/sprints/SPRINT-001", new { status = "completed" })).Status);
        Assert.Equal("done", (string)(await Item("SB-007"))["stage"]!);
        Assert.Equal(before, (await Item("SB-006")).ToJsonString());
    }

    [Fact]
    public async Task An_urgent_decision_needs_nobody_unless_there_is_a_question_on_it()
    {
        var slug = await Board(""", { "id": "DD-002", "type": "decision", "title": "Urgent once", "stage": "inbox", "priority": "urgent" }""");
        Assert.Empty((await Get($"/api/boards/{slug}/needs")).Body!["urgent"]!.AsArray());
        var dd = (await Get($"/api/boards/{slug}/items/DD-002?derived=true")).Body!.AsObject();
        Assert.False((bool)dd["needsYou"]!);
        Assert.False(dd.ContainsKey("column"));
        await Post($"/api/boards/{slug}/questions", new { on = "DD-002", text = "Still true?" });
        Assert.True((bool)(await Get($"/api/boards/{slug}/items/DD-002?derived=true")).Body!["needsYou"]!);
        Assert.Empty((await Get($"/api/boards/{slug}/needs")).Body!["urgent"]!.AsArray());
    }

    [Fact]
    public async Task Every_item_has_its_state_and_needs_counts_the_same_ones()
    {
        var slug = await Board(
            """
            ,
            { "id": "SB-006", "type": "issue", "title": "Urgent, in a plan", "stage": "inbox", "priority": "critical", "taskId": "TASK-001" },
            { "id": "SB-007", "type": "issue", "title": "Exploring, in a plan", "stage": "inbox", "exploring": true, "taskId": "TASK-001" },
            { "id": "SB-008", "type": "issue", "title": "Exploring", "stage": "inbox", "exploring": true },
            { "id": "SB-009", "type": "issue", "title": "A label does not make it exploring", "stage": "inbox", "labels": ["grill"] },
            { "id": "SB-00", "type": "issue", "title": "Its key is inside SB-002, which a task names", "stage": "inbox" },
            { "id": "SB-010", "type": "issue", "title": "Urgent and done", "stage": "done", "priority": "urgent" }
            """
        );
        var items = (await Get($"/api/boards/{slug}/items?derived=true")).Body!.AsArray();
        // The state, the column, and the two flags: x is exploring, ! needs you.
        Assert.Equal(
            new Dictionary<string, string>
            {
                ["SB-001"] = "backlog inbox", ["SB-002"] = "active inbox", ["SB-003"] = "backlog inbox", ["SB-004"] = "done done", ["DD-001"] = "backlog -",
                ["SB-006"] = "active ready !", ["SB-007"] = "active exploring x", ["SB-008"] = "backlog exploring x", ["SB-009"] = "backlog inbox",
                ["SB-00"] = "backlog inbox", ["SB-010"] = "done done",
            },
            items.ToDictionary(
                x => (string)x!["id"]!,
                x => $"{x!["state"]} {x["column"] ?? "-"}{((bool)x["exploring"]! ? " x" : "")}{((bool)x["needsYou"]! ? " !" : "")}"
            )
        );
        // The same board through /needs: urgent, and the backlog that the state counts, without the decision.
        var needs = (await Get($"/api/boards/{slug}/needs")).Body!;
        Assert.Equal(["SB-006"], Ids(needs["urgent"]));
        Assert.Equal(5, (int)needs["backlog"]!["count"]!);
        // A closed plan links nothing: its issues go back to the backlog.
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/plans/PLAN-001", new { stage = "closed" });
        var back = (await Get($"/api/boards/{slug}/items/SB-002?derived=true")).Body!.AsObject();
        Assert.Equal(("backlog", "inbox", false), ((string)back["state"]!, (string)back["column"]!, back.ContainsKey("plan")));
    }

    [Fact]
    public async Task An_issue_and_a_task_stand_in_one_column_and_the_first_rule_that_holds_wins()
    {
        var now = Ago(TimeSpan.FromHours(1));
        const string pick = """ "nextUp": { "reason": "r" } """;
        var slug = await Board(
            $$"""
            ,
            { "id": "SB-010", "type": "issue", "title": "Closed", "stage": "closed", "assignee": "a", "assignedAt": "{{now}}" },
            { "id": "SB-011", "type": "issue", "title": "Claimed, blocked, picked", "stage": "inbox", "assignee": "a", "assignedAt": "{{now}}", "blockedBy": ["SB-001"], {{pick}} },
            { "id": "SB-012", "type": "issue", "title": "A claim that lapsed", "stage": "inbox", "assignee": "a", "assignedAt": "{{Ago(TimeSpan.FromHours(5))}}" },
            { "id": "SB-013", "type": "issue", "title": "Blocked, picked, exploring", "stage": "inbox", "exploring": true, "blockedBy": ["SB-001"], {{pick}} },
            { "id": "SB-014", "type": "issue", "title": "Waits for resolved and unknown", "stage": "inbox", "blockedBy": ["SB-004", "SB-010", "SB-005", "SB-999", "TASK-002", "TASK-003"] },
            { "id": "SB-015", "type": "issue", "title": "Picked and exploring", "stage": "inbox", "exploring": true, {{pick}} },
            { "id": "SB-016", "type": "issue", "title": "Exploring, in a plan", "stage": "inbox", "exploring": true, "taskId": "TASK-001" },
            { "id": "SB-017", "type": "issue", "title": "Its task runs", "stage": "inbox", "taskId": "TASK-012" },
            { "id": "SB-018", "type": "issue", "title": "Its task's title names it, and waits", "stage": "inbox" },
            { "id": "SB-019", "type": "issue", "title": "A running task only refers to it", "stage": "inbox" },
            { "id": "SB-020", "type": "issue", "title": "Urgent", "stage": "inbox", "priority": "urgent" },
            { "id": "SB-021", "type": "issue", "title": "Names an open plan", "stage": "inbox", "related": ["PLAN-002", "PLAN-001"] },
            { "id": "SB-022", "type": "issue", "title": "Names a done plan", "stage": "inbox", "related": ["PLAN-002"] }
            """
        );
        await Post($"/api/boards/{slug}/plans", new { title = "Runs", tasks = new object[] { new { title = "One" } } });
        var tasks = new object[]
        {
            new { title = "Runs, blocked", description = "Not this: SB-019 is out of scope." }, new { title = "Fix SB-018", blockedBy = new[] { "Task 1" } }, new { title = "Free" },
        };
        await Post($"/api/boards/{slug}/plans", new { title = "Work", tasks });
        var plan = (await Get($"/api/boards/{slug}/plans/PLAN-004")).Body!["tasks"]!.AsArray().Select(t => (string)t!["id"]!).ToList();
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/plans/PLAN-004/tasks/{plan[0]}", new { status = "in_progress" });
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/SB-017", new { taskId = plan[0] });

        var items = (await Get($"/api/boards/{slug}/items?derived=true")).Body!.AsArray();
        JsonObject Item(string key) => items.Single(x => (string)x!["id"]! == key)!.AsObject();
        Assert.Equal(
            "DD-001: , SB-001: inbox, SB-002: inbox, SB-003: inbox, SB-004: done, SB-010: , SB-011: progress, SB-012: inbox, SB-013: blocked, SB-014: inbox, "
                + "SB-015: ready, SB-016: exploring, SB-017: progress, SB-018: blocked, SB-019: inbox, SB-020: inbox, SB-021: ready, SB-022: inbox",
            string.Join(", ", items.Select(x => $"{x!["id"]}: {x["column"]}"))
        );
        // A description that names an issue leaves it where it was and puts no plan on it, but the issue
        // is still active: the expiry spares it.
        Assert.False(Item("SB-002").ContainsKey("plan") || Item("SB-019").ContainsKey("plan"));
        Assert.Equal(("active", "active", "PLAN-001"), ((string)Item("SB-002")["state"]!, (string)Item("SB-019")["state"]!, (string)Item("SB-021")["plan"]!));
        // Triage, the backlog's count and the expiry go by that state, as before, and triage still names the plan.
        var triage = (await Get($"/api/boards/{slug}/triage")).Body!;
        string? InTriage(string key) => (string?)triage["open"]!.AsArray().Single(x => (string)x!["id"]! == key)!["plan"];
        Assert.Equal(("PLAN-001", "PLAN-004"), (InTriage("SB-002"), InTriage("SB-019")));
        var needs = (await Get($"/api/boards/{slug}/needs")).Body!;
        Assert.Equal(items.Count(x => (string)x!["state"]! == "backlog" && (string)x["type"]! == "issue"), (int)needs["backlog"]!["count"]!);
        // What the column rests on.
        Assert.Equal(["SB-001"], Item("SB-013")["blockers"]!.AsArray().Select(x => (string)x!));
        Assert.Equal((plan[1], plan[0]), ((string)Item("SB-018")["task"]!, (string)Item("SB-018")["blockers"]!.AsArray().Single()!));
        Assert.False(Item("SB-014").ContainsKey("blockers") || Item("SB-019").ContainsKey("task"));
        Assert.True((bool)Item("SB-011")["claimed"]!);
        Assert.Equal(DateTimeOffset.Parse(now).AddHours(4), DateTimeOffset.Parse((string)Item("SB-011")["claimUntil"]!));
        Assert.False(Item("SB-012").ContainsKey("claimed") || Item("SB-010").ContainsKey("claimed"));

        // The tasks. A done plan's undone task was dropped: TASK-003 has no column.
        var work = (await Get($"/api/boards/{slug}/plans?derived=true&fields=id,work")).Body!.AsArray().ToDictionary(p => (string)p!["id"]!, p => p!["work"]!);
        string Columns(string p) => string.Join(" ", work[p].AsObject().Select(t => (string)t.Value!["column"]!));
        Assert.Equal(("ready done", "", "progress blocked ready"), (Columns("PLAN-001"), Columns("PLAN-002"), Columns("PLAN-004")));
        Assert.Equal(plan[0], (string)work["PLAN-004"][plan[1]]!["blockers"]!.AsArray().Single()!);

        // A plain read has none of it.
        var plain = (await Get($"/api/boards/{slug}/items/SB-011")).Body!.AsObject();
        Assert.All(new[] { "column", "blockers", "task", "claimed", "claimUntil" }, k => Assert.False(plain.ContainsKey(k)));
        Assert.False((await Get($"/api/boards/{slug}/plans/PLAN-004")).Body!.AsObject().ContainsKey("work"));
    }

    [Fact]
    public async Task Plans_designs_and_projects_say_if_they_are_open_only_when_asked()
    {
        var slug = await Board();
        await Post($"/api/boards/{slug}/designs", new { title = "Open design" });
        await Post($"/api/boards/{slug}/designs", new { title = "Closed design" });
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/designs/SDD-002", new { stage = "closed" });
        await Post($"/api/boards/{slug}/sprints", new { name = "Later" });
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/sprints/SPRINT-002", new { status = "planned" });
        await Post($"/api/boards/{slug}/sprints", new { name = "Over" });
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/sprints/SPRINT-003", new { status = "completed" });

        async Task Open(string list, params List<bool> expected) =>
            Assert.Equal(expected, (await Get($"/api/boards/{slug}/{list}?derived=true&fields=id,open")).Body!.AsArray().Select(x => (bool)x!["open"]!).ToList());
        await Open("plans", true, false); // PLAN-002 is done
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/plans/PLAN-001", new { stage = "closed" });
        await Open("plans", false, false);
        await Open("designs", true, false);
        // A planned project has not been completed: it is open.
        await Open("sprints", true, true, false);

        foreach (var one in new[] { "plans/PLAN-001", "designs/SDD-001", "sprints/SPRINT-001", "items/SB-001" })
        {
            Assert.True((await Get($"/api/boards/{slug}/{one}?derived=true")).Body!.AsObject().ContainsKey("open"));
            var plain = (await Get($"/api/boards/{slug}/{one}")).Body!.AsObject();
            Assert.False(plain.ContainsKey("open") || plain.ContainsKey("progress") || plain.ContainsKey("column"));
        }
    }

    [Fact]
    public async Task A_projects_progress_is_its_plans_tasks_or_its_issues_when_no_plan_counts()
    {
        // The board's own plans are in no project. Every issue here is new.
        var slug = await Board(
            """
            ,
            { "id": "SB-006", "type": "issue", "title": "Done", "stage": "done", "sprintId": "SPRINT-001" },
            { "id": "SB-007", "type": "issue", "title": "Closed", "stage": "closed", "sprintId": "SPRINT-001" },
            { "id": "SB-008", "type": "issue", "title": "Open", "stage": "inbox", "sprintId": "SPRINT-001" },
            { "id": "DD-002", "type": "decision", "title": "Not work", "stage": "inbox", "sprintId": "SPRINT-001" }
            """
        );
        async Task<(int, int, string)> Progress()
        {
            var one = (await Get($"/api/boards/{slug}/sprints/SPRINT-001?derived=true")).Body!["progress"]!;
            var listed = (await Get($"/api/boards/{slug}/sprints?derived=true")).Body!.AsArray().Single()!["progress"]!;
            Assert.Equal(one.ToJsonString(), listed.ToJsonString());
            return ((int)one["done"]!, (int)one["total"]!, (string)one["of"]!);
        }
        // The closed one was dropped: it is not in the total.
        Assert.Equal((1, 2, "issues"), await Progress());
        // An archived issue counts for nothing.
        await Post($"/api/boards/{slug}/items/archive", new { ids = new[] { "SB-006" } });
        Assert.Equal((0, 1, "issues"), await Progress());

        // PLAN-001 is open: both its tasks count, one is done.
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/plans/PLAN-001", new { sprintId = "SPRINT-001" });
        Assert.Equal((1, 2, "tasks"), await Progress());
        // PLAN-002 is done with its one task still pending: that task was dropped.
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/plans/PLAN-002", new { sprintId = "SPRINT-001" });
        Assert.Equal((1, 2, "tasks"), await Progress());
        // A closed plan keeps its finished work and drops the rest. So does a done one.
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/plans/PLAN-001", new { stage = "closed" });
        Assert.Equal((1, 1, "tasks"), await Progress());
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/plans/PLAN-001", new { stage = "done" });
        Assert.Equal((1, 1, "tasks"), await Progress());
        // With no task to count, the issues count.
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/plans/PLAN-001", new { sprintId = (string?)null });
        Assert.Equal((0, 1, "issues"), await Progress());
    }

    [Fact]
    public async Task An_archived_item_is_not_open_and_triage_shows_no_plan_on_it()
    {
        var slug = await Board(""", { "id": "SB-006", "type": "issue", "title": "Linked", "stage": "inbox", "priority": "urgent", "taskId": "TASK-001", "nextUp": { "reason": "r" } }""");
        Assert.Equal("PLAN-001", (string?)(await Get($"/api/boards/{slug}/triage")).Body!["open"]!.AsArray().Single(x => (string)x!["id"]! == "SB-006")!["plan"]);
        await Post($"/api/boards/{slug}/items/archive", new { ids = new[] { "SB-006" } });
        // Its stage is still inbox: the archive alone makes it not open.
        var one = (await Get($"/api/boards/{slug}/items/archived?derived=true")).Body!.AsArray().Single(x => (string)x!["id"]! == "SB-006")!.AsObject();
        Assert.Equal(("archived", false, false), ((string)one["state"]!, (bool)one["open"]!, (bool)one["needsYou"]!));
        Assert.False(one.ContainsKey("plan") || one.ContainsKey("column"));
        var triage = (await Get($"/api/boards/{slug}/triage")).Body!;
        Assert.False(triage["archived"]!.AsArray().Single(x => (string)x!["id"]! == "SB-006")!.AsObject().ContainsKey("plan"));
        Assert.Empty(triage["nextUp"]!.AsArray());
    }

    // --- expiry ---

    [Fact]
    public async Task The_expiry_archives_backlog_items_untouched_for_more_than_14_days_and_spares_the_rest()
    {
        var old = Ago(TimeSpan.FromDays(14) + TimeSpan.FromHours(1));
        var young = Ago(TimeSpan.FromDays(14) - TimeSpan.FromHours(1));
        // Exploring items get 60 days.
        var stale = Ago(TimeSpan.FromDays(60) + TimeSpan.FromHours(1));
        var nearly = Ago(TimeSpan.FromDays(60) - TimeSpan.FromHours(1));
        var slug = await Board(
            $$"""
            ,
            { "id": "SB-010", "type": "issue", "title": "Old", "stage": "inbox", "updatedAt": "{{old}}" },
            { "id": "SB-011", "type": "issue", "title": "Just under 14 days", "stage": "inbox", "updatedAt": "{{young}}" },
            { "id": "SB-012", "type": "issue", "title": "Old, linked to a task", "stage": "inbox", "updatedAt": "{{old}}" },
            { "id": "SB-013", "type": "issue", "title": "Old, named by an open task", "stage": "inbox", "updatedAt": "{{old}}" },
            { "id": "SB-014", "type": "issue", "title": "Old, exploring", "stage": "inbox", "exploring": true, "updatedAt": "{{old}}" },
            { "id": "SB-015", "type": "issue", "title": "Old, asked about", "stage": "inbox", "updatedAt": "{{old}}" },
            { "id": "SB-016", "type": "issue", "title": "Old, done", "stage": "done", "updatedAt": "{{old}}" },
            { "id": "TERM-001", "type": "term", "title": "Old term", "stage": "inbox", "updatedAt": "{{old}}" },
            { "id": "DC-001", "type": "concern", "title": "Old concern", "stage": "inbox", "createdAt": "{{old}}" },
            { "id": "SB-017", "type": "issue", "title": "Old, picked for next up", "stage": "inbox", "updatedAt": "{{old}}" },
            { "id": "SB-018", "type": "issue", "title": "Exploring, over 60 days", "stage": "inbox", "exploring": true, "updatedAt": "{{stale}}" },
            { "id": "SB-019", "type": "issue", "title": "Exploring stage, just under 60 days", "stage": "exploring", "updatedAt": "{{nearly}}" },
            { "id": "SB-020", "type": "issue", "title": "Exploring stage, over 60 days", "stage": "exploring", "updatedAt": "{{stale}}" }
            """
        );
        await Send(HttpMethod.Patch, $"/api/boards/{slug}/plans/PLAN-001/tasks/TASK-001", new { description = "Fixes SB-002 and SB-013." });
        using (var scope = factory.Services.CreateScope())
        {
            // Link SB-012 and ask about SB-015 without touching updatedAt: the facts alone must spare them.
            var db = scope.ServiceProvider.GetRequiredService<BoardDb>();
            var board = db.Boards.Single(b => b.Slug == slug);
            var sb012 = db.Records.Single(r => r.BoardId == board.Id && r.Key == "SB-012");
            sb012.Fields = System.Text.Json.JsonDocument.Parse("""{"taskId":"TASK-001"}""");
            var sb015 = db.Records.Single(r => r.BoardId == board.Id && r.Key == "SB-015");
            // Next up through triage, which leaves updatedAt as it was: triage's pick spares it.
            var sb017 = db.Records.Single(r => r.BoardId == board.Id && r.Key == "SB-017");
            sb017.Fields = System.Text.Json.JsonDocument.Parse("""{"nextUp":{"reason":"r","at":"2026-01-01T00:00:00.000Z"}}""");
            db.Questions.Add(new Question { Id = Guid.NewGuid(), BoardId = board.Id, Key = "Q-001", RecordId = sb015.Id, Text = "?", CreatedAt = DateTimeOffset.UtcNow });
            await db.SaveChangesAsync();
        }

        var dry = (await Post($"/api/boards/{slug}/items/expire", new { dryRun = true })).Body!;
        Assert.Equal(["DC-001", "SB-010", "SB-018", "SB-020"], Ids(dry["items"]));
        // A longer `days` than 60 holds for exploring items too.
        var longer = await Post($"/api/boards/{slug}/items/expire", new { dryRun = true, days = 61 });
        Assert.Empty(longer.Body!["items"]!.AsArray());
        Assert.True((bool)dry["dryRun"]!);
        Assert.Equal(HttpStatusCode.OK, (await Get($"/api/boards/{slug}/items/SB-010")).Status);

        var run = (await Post($"/api/boards/{slug}/items/expire")).Body!;
        Assert.Equal(4, (int)run["archived"]!);
        // Left in the backlog: SB-001, SB-003, SB-011, SB-014 (exploring, 14 days), SB-015 (asked
        // about), SB-017 (next up), SB-019 (exploring, under 60 days).
        Assert.Equal(7, (int)run["backlog"]!["count"]!);
        Assert.Equal(HttpStatusCode.NotFound, (await Get($"/api/boards/{slug}/items/SB-010")).Status);
        var live = Ids((await Get($"/api/boards/{slug}/items")).Body);
        foreach (var kept in new[] { "SB-011", "SB-012", "SB-013", "SB-014", "SB-015", "SB-016", "SB-017", "SB-019", "TERM-001", "DD-001" }) Assert.Contains(kept, live);
        Assert.Equal(0, (int)(await Post($"/api/boards/{slug}/items/expire")).Body!["archived"]!);
        Assert.Equal(HttpStatusCode.BadRequest, (await Post($"/api/boards/{slug}/items/expire", new { days = 0 })).Status);
    }

    [Fact]
    public async Task The_backlog_count_says_how_far_over_the_cap_it_is()
    {
        var extra = string.Concat(Enumerable.Range(20, 31).Select(n => $$""", { "id": "SB-{{n:D3}}", "type": "issue", "title": "x", "stage": "inbox" }"""));
        var slug = await Board(extra);
        var backlog = (await Get($"/api/boards/{slug}/needs")).Body!["backlog"]!;
        // SB-001, SB-003 and the 31 new ones.
        Assert.Equal((33, 3), ((int)backlog["count"]!, (int)backlog["over"]!));
    }

    // --- the DD-043 migration's two writes ---

    [Fact]
    public async Task A_patch_can_change_an_items_type_and_the_item_keeps_its_key()
    {
        var slug = await Board();
        var made = (await Post($"/api/boards/{slug}/items", new { type = "gap", title = "No path to the door" })).Body!;
        Assert.Equal("GAP-001", (string)made["id"]!);

        var (status, r) = await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/GAP-001", new { type = "issue", labels = new[] { "bug" } });
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal(("GAP-001", "issue"), ((string)r!["id"]!, (string)r["type"]!));
        var item = (await Get($"/api/boards/{slug}/items/GAP-001")).Body!;
        Assert.Equal("issue", (string)item["type"]!);
        Assert.Contains("GAP-001", Ids((await Get($"/api/boards/{slug}/items?type=issue")).Body));
        Assert.DoesNotContain("GAP-001", Ids((await Get($"/api/boards/{slug}/items?type=gap")).Body));
        // The counter is the gap prefix's still: the next issue is SB-006, the next gap GAP-002.
        Assert.Equal("SB-006", (string)(await Post($"/api/boards/{slug}/items", new { title = "x" })).Body!["id"]!);

        var bad = await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/GAP-001", new { type = "bogus" });
        Assert.Equal(HttpStatusCode.BadRequest, bad.Status);
        Assert.Contains("Unknown type \"bogus\"", (string)bad.Body!["error"]!);
        var none = await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/GAP-001", new { type = (string?)null });
        Assert.Equal(HttpStatusCode.BadRequest, none.Status);
        // Not a record of another kind, and not across the line between work and decisions or terms.
        foreach (var kind in new[] { "design", "plan", "sprint", "task", "milestone" })
        {
            var refused = await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/GAP-001", new { type = kind });
            Assert.Equal(HttpStatusCode.BadRequest, refused.Status);
            Assert.Equal($"An item cannot become a {kind}.", (string)refused.Body!["error"]!);
        }
        var decision = await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/GAP-001", new { type = "decision" });
        Assert.Equal(HttpStatusCode.BadRequest, decision.Status);
        Assert.Contains("cannot change from issue to decision", (string)decision.Body!["error"]!);
        Assert.Equal("issue", (string)(await Get($"/api/boards/{slug}/items/GAP-001")).Body!["type"]!);
        var term = (string)(await Post($"/api/boards/{slug}/items", new { type = "term", title = "Board" })).Body!["id"]!;
        Assert.Equal(HttpStatusCode.BadRequest, (await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/{term}", new { type = "issue" })).Status);
        // Its own type again changes nothing, and is allowed.
        Assert.Equal(HttpStatusCode.OK, (await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/{term}", new { type = "term" })).Status);
        Assert.Equal(HttpStatusCode.OK, (await Send(HttpMethod.Patch, $"/api/boards/{slug}/items/GAP-001", new { type = "concern" })).Status);
    }

    [Fact]
    public async Task Designs_go_to_the_archive_and_leave_the_design_list()
    {
        var slug = await Board();
        await Post($"/api/boards/{slug}/designs", new { title = "Login design" });
        await Post($"/api/boards/{slug}/designs", new { title = "Kept design" });

        var (status, r) = await Post($"/api/boards/{slug}/designs/archive", new { ids = new[] { "SDD-001", "SDD-001", "SDD-404", "SB-001" } });
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal(1, (int)r!["archived"]!);
        Assert.Equal(["SDD-001"], r["ids"]!.AsArray().Select(x => (string)x!));
        Assert.Equal(["SDD-002"], Ids((await Get($"/api/boards/{slug}/designs")).Body));
        Assert.Equal(HttpStatusCode.NotFound, (await Get($"/api/boards/{slug}/designs/SDD-001")).Status);
        // An item key is not a design: SB-001 stays on the board.
        Assert.Contains("SB-001", Ids((await Get($"/api/boards/{slug}/items")).Body));
        Assert.Equal(0, (int)(await Post($"/api/boards/{slug}/designs/archive", new { ids = new[] { "SDD-001" } })).Body!["archived"]!);

        Assert.Equal(HttpStatusCode.BadRequest, (await Post($"/api/boards/{slug}/designs/archive", new { })).Status);
        Assert.Equal(HttpStatusCode.BadRequest, (await Post($"/api/boards/{slug}/designs/archive", new { ids = new string[0], days = 1 })).Status);
        using var anon = factory.CreateClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await Send(HttpMethod.Post, $"/api/boards/{slug}/designs/archive", new { ids = new[] { "SDD-002" } }, anon)).Status);
    }
}
