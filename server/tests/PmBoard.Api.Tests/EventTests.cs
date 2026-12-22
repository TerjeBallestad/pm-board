using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using PmBoard.Api.Boards;
using PmBoard.Api.Data;
using PmBoard.Api.Import;

namespace PmBoard.Api.Tests;

public class EventTests(BoardFactory factory) : IClassFixture<BoardFactory>
{
    private async Task<string> Board()
    {
        var slug = "events-" + Guid.NewGuid().ToString("N")[..8];
        var dump = JsonNode.Parse(
            $$"""
            { "format": "pm-v0-export", "board": { "slug": "{{slug}}", "name": "E", "config": {} },
              "items": [ { "id": "SB-001", "type": "issue", "title": "One", "stage": "inbox" } ],
              "designs": [], "sprints": [], "milestones": [],
              "plans": [ { "id": "PLAN-001", "title": "P", "tasks": [ { "id": "TASK-001", "title": "T", "status": "pending" } ] } ],
              "archive": { "items": [], "designs": [], "archivedAt": {} }, "quarantined": [], "notRead": [] }
            """
        )!;
        await Listening();
        var events = factory.Services.GetRequiredService<BoardEvents>();
        var (id, queue) = events.Watch();
        try
        {
            using var scope = factory.Services.CreateScope();
            await new V0Importer(scope.ServiceProvider.GetRequiredService<BoardDb>()).ImportAsync(dump);
            // The import has events of its own, and one is an update: a new task is an update of its plan.
            // Postgres delivers in commit order, so when this mark arrives, a stream opened now hears none of them.
            var mark = Guid.NewGuid();
            await Sql("SELECT pg_notify('board_changes', json_build_object('board', {0}, 'entity', 'mark', 'id', '', 'action', 'mark')::text)", mark);
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            while ((await queue.ReadAsync(cts.Token)).Board != mark) { }
        }
        finally
        {
            events.Unwatch(id);
        }
        return slug;
    }

    private async Task Listening()
    {
        var events = factory.Services.GetRequiredService<BoardEvents>();
        for (var i = 0; i < 100 && !events.Listening; i++) await Task.Delay(50);
        Assert.True(events.Listening);
    }

    /// <summary>Opens the event stream and returns a reader for its data lines.</summary>
    private async Task<(StreamReader Reader, HttpResponseMessage Res)> Open(string? acceptEncoding = null)
    {
        await Listening();
        var client = factory.CreateClient();
        var req = new HttpRequestMessage(HttpMethod.Get, "/api/events");
        if (acceptEncoding is not null) req.Headers.Add("Accept-Encoding", acceptEncoding);
        var res = await client.SendAsync(
            req,
            HttpCompletionOption.ResponseHeadersRead
        );
        Assert.Equal("text/event-stream", res.Content.Headers.ContentType?.MediaType);
        var reader = new StreamReader(await res.Content.ReadAsStreamAsync());
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        Assert.Equal(": connected", await reader.ReadLineAsync(cts.Token));
        return (reader, res);
    }

    /// <summary>The next event that is not a create.</summary>
    private static async Task<JsonNode> Next(StreamReader reader)
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        while (true)
        {
            var line = await reader.ReadLineAsync(cts.Token);
            if (line is null || !line.StartsWith("data: ")) continue;
            var e = JsonNode.Parse(line["data: ".Length..])!;
            if ((string?)e["action"] != "create") return e;
        }
    }

    /// <summary>The next event of one board that is not a create. Another test's board may change meanwhile.</summary>
    private static async Task<JsonNode> Next(StreamReader reader, string slug)
    {
        while (true)
        {
            var e = await Next(reader);
            if ((string?)e["board"] == slug) return e;
        }
    }

    private async Task Sql(string sql, params object[] args)
    {
        using var scope = factory.Services.CreateScope();
        await scope.ServiceProvider.GetRequiredService<BoardDb>().Database.ExecuteSqlRawAsync(sql, args);
    }

    private static string Event(JsonNode e) => $"{e["entity"]} {e["id"]} {e["action"]}";

    [Fact]
    public async Task A_change_made_anywhere_in_the_database_reaches_the_stream_in_0x_shape()
    {
        var slug = await Board();
        var (reader, res) = await Open();
        using (res)
        {
            await Sql("UPDATE records SET title = 'Renamed' WHERE key = 'SB-001' AND board_id = (SELECT id FROM boards WHERE slug = {0})", slug);
            Assert.Equal("item SB-001 update", Event(await Next(reader, slug)));
        }
    }

    [Fact]
    public async Task A_task_change_is_its_plan_update_and_archiving_is_archive()
    {
        var slug = await Board();
        var (reader, res) = await Open();
        using (res)
        {
            await Sql("UPDATE records SET status = 'done' WHERE key = 'TASK-001' AND board_id = (SELECT id FROM boards WHERE slug = {0})", slug);
            Assert.Equal("plan PLAN-001 update", Event(await Next(reader, slug)));
            await Sql("UPDATE records SET archived_at = now() WHERE key = 'SB-001' AND board_id = (SELECT id FROM boards WHERE slug = {0})", slug);
            Assert.Equal("item SB-001 archive", Event(await Next(reader, slug)));
        }
    }

    [Fact]
    public async Task A_new_comment_is_an_update_of_its_record()
    {
        var slug = await Board();
        var (reader, res) = await Open();
        using (res)
        {
            await Sql(
                "INSERT INTO comments (id, record_id, kind, text, position) SELECT gen_random_uuid(), id, 'comment', 'hi', 0 FROM records WHERE key = 'SB-001' AND board_id = (SELECT id FROM boards WHERE slug = {0})",
                slug
            );
            Assert.Equal("item SB-001 update", Event(await Next(reader, slug)));
        }
    }

    [Fact]
    public async Task One_stream_for_every_board_names_the_board_of_each_change()
    {
        var one = await Board();
        var two = await Board();
        var (reader, res) = await Open();
        using (res)
        {
            async Task Touch(string slug) =>
                await Sql("UPDATE records SET title = 'x' WHERE key = 'SB-001' AND board_id = (SELECT id FROM boards WHERE slug = {0})", slug);
            // Another test's board may change meanwhile: this stream hears it too.
            async Task<string> Mine()
            {
                while (true)
                {
                    var e = await Next(reader);
                    if ((string)e["board"]! is var b && (b == one || b == two || b == one + "-new")) return $"{b} {Event(e)}";
                }
            }
            await Touch(one);
            Assert.Equal($"{one} item SB-001 update", await Mine());
            await Touch(two);
            Assert.Equal($"{two} item SB-001 update", await Mine());
            // A renamed board is named by its new slug.
            await Sql("UPDATE boards SET slug = {0} WHERE slug = {1}", one + "-new", one);
            await Touch(one + "-new");
            Assert.Equal($"{one}-new item SB-001 update", await Mine());
        }
    }

    [Fact]
    public async Task A_watcher_that_falls_behind_gets_a_resync_and_not_a_gap()
    {
        var slug = await Board();
        await Sql(
            "INSERT INTO records (id, board_id, kind, key, title, blocked_by, fields) SELECT gen_random_uuid(), id, 'item', 'SB-9' || n, 'x', '{{}}', '{{}}' FROM boards, generate_series(1, 300) n WHERE slug = {0}",
            slug
        );
        await Task.Delay(500);
        var events = factory.Services.GetRequiredService<BoardEvents>();
        var (id, queue) = events.Watch();
        await Sql("UPDATE records SET title = 'y' WHERE board_id = (SELECT id FROM boards WHERE slug = {0})", slug);
        var seen = new List<string>();
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        while (!seen.Contains("resync"))
        {
            await Task.Delay(300, cts.Token);
            while (queue.TryRead(out var e)) seen.Add(e.Action);
        }
        // The resync stands in place of the events before it.
        Assert.Equal("resync", seen[0]);
        Assert.True(seen.Count < 256);
        events.Unwatch(id);
    }

    [Theory]
    [InlineData("gzip")]
    [InlineData("br")]
    public async Task An_event_arrives_at_once_when_the_browser_accepts_compression(string encoding)
    {
        var slug = await Board();
        var (reader, res) = await Open(encoding);
        using (res)
        {
            Assert.Empty(res.Content.Headers.ContentEncoding);
            await Sql("UPDATE records SET title = 'x' WHERE key = 'SB-001' AND board_id = (SELECT id FROM boards WHERE slug = {0})", slug);
            var sent = System.Diagnostics.Stopwatch.StartNew();
            await Next(reader, slug);
            Assert.True(sent.Elapsed < TimeSpan.FromSeconds(2), $"the event took {sent.Elapsed}");
        }
    }

    [Fact]
    public async Task A_browser_that_goes_away_is_no_longer_watched()
    {
        var events = factory.Services.GetRequiredService<BoardEvents>();
        async Task Settles(int count)
        {
            for (var i = 0; i < 100 && events.Watching != count; i++) await Task.Delay(50);
            Assert.Equal(count, events.Watching);
        }
        // Streams of the tests before this one may still close.
        await Settles(0);
        var (_, res) = await Open();
        await Settles(1);
        res.Dispose();
        await Settles(0);
    }

    [Fact]
    public async Task When_the_listener_comes_back_after_a_drop_every_stream_gets_a_resync()
    {
        var (one, two) = (await Open(), await Open());
        using (one.Res)
        using (two.Res)
        {
            await Sql("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query = 'LISTEN board_changes'");
            async Task Resync(StreamReader reader)
            {
                while ((string)(await Next(reader))["action"]! != "resync") { }
            }
            await Resync(one.Reader);
            await Resync(two.Reader);
        }
    }

    [Fact]
    public async Task A_board_made_or_renamed_is_an_event()
    {
        var slug = "made-" + Guid.NewGuid().ToString("N")[..8];
        var http = await factory.Writer();
        var (reader, res) = await Open();
        using (res)
        {
            async Task<string> About(string board)
            {
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
                while (true)
                {
                    var line = await reader.ReadLineAsync(cts.Token);
                    if (line is null || !line.StartsWith("data: ")) continue;
                    var e = JsonNode.Parse(line["data: ".Length..])!;
                    if ((string?)e["board"] == board) return Event(e);
                }
            }
            (await http.PostAsJsonAsync("/api/boards", new { slug })).EnsureSuccessStatusCode();
            Assert.Equal($"board {slug} create", await About(slug));
            (await http.PatchAsJsonAsync($"/api/boards/{slug}", new { slug = slug + "-new" })).EnsureSuccessStatusCode();
            Assert.Equal($"board {slug}-new update", await About(slug + "-new"));
        }
    }
}
