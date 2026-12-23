using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using PmBoard.Api.Boards;
using PmBoard.Api.Data;
using PmBoard.Api.Import;

namespace PmBoard.Api.Tests;

/// <summary>
/// The list reads on a board that is longer than one batch (ReadRoutes.Stream), and many of them at
/// once (HeavyReads). tools/memory-check.mjs checks what they cost.
/// </summary>
public class HeavyReadTests(BoardFactory factory) : IClassFixture<BoardFactory>
{
    private const int Many = 45;

    /// <summary>45 items and 45 plans, with comments, and tasks with notes. <paramref name="bulk"/> characters of noise in each item.</summary>
    private static async Task<string> Board(IServiceProvider services, int bulk = 0)
    {
        var slug = "heavy-" + Guid.NewGuid().ToString("N")[..8];
        var noise = new Random(1);
        string Text(string s) => s + (bulk == 0 ? "" : Convert.ToBase64String(Enumerable.Range(0, bulk * 3 / 4).Select(_ => (byte)noise.Next(256)).ToArray()));
        static JsonArray List(Func<int, JsonNode> one) => new(Enumerable.Range(1, Many).Select(one).ToArray());
        JsonArray Thread(string on) => [new JsonObject { ["id"] = "c1", ["author"] = "a", ["text"] = $"first on {on}" }, new JsonObject { ["id"] = "c2", ["author"] = "b", ["text"] = $"second on {on}" }];
        var dump = new JsonObject
        {
            ["format"] = "pm-v0-export",
            ["board"] = new JsonObject { ["slug"] = slug, ["name"] = "Heavy", ["config"] = new JsonObject() },
            ["items"] = List(i => new JsonObject { ["id"] = $"SB-{i:000}", ["type"] = "issue", ["title"] = $"Item {i}", ["stage"] = "inbox", ["body"] = Text($"Body {i} "), ["comments"] = Thread($"SB-{i:000}") }),
            ["designs"] = new JsonArray(),
            ["plans"] = List(i => new JsonObject
            {
                ["id"] = $"PLAN-{i:000}",
                ["title"] = $"Plan {i}",
                ["stage"] = i % 3 == 0 ? "done" : "planned",
                ["comments"] = Thread($"PLAN-{i:000}"),
                ["tasks"] = new JsonArray(
                    new JsonObject { ["id"] = $"TASK-{i * 2:000}", ["title"] = "Second by number", ["status"] = "done", ["progressNotes"] = new JsonArray(new JsonObject { ["text"] = $"note {i}", ["timestamp"] = "2026-01-05T00:00:00.000Z" }) },
                    new JsonObject { ["id"] = $"TASK-{i * 2 - 1:000}", ["title"] = "First by number", ["status"] = "pending" }
                ),
            }),
            ["sprints"] = new JsonArray(),
            ["milestones"] = new JsonArray(),
            ["archive"] = new JsonObject { ["items"] = new JsonArray(), ["designs"] = new JsonArray(), ["archivedAt"] = new JsonObject() },
            ["quarantined"] = new JsonArray(),
            ["sidecarTests"] = new JsonObject(),
            ["notRead"] = new JsonArray(),
            ["attachments"] = new JsonArray(),
        };
        using var scope = services.CreateScope();
        await new V0Importer(scope.ServiceProvider.GetRequiredService<BoardDb>()).ImportAsync(JsonNode.Parse(dump.ToJsonString())!);
        return slug;
    }

    private async Task<JsonArray> Get(string path) => JsonNode.Parse(await factory.CreateClient().GetStringAsync(path))!.AsArray();

    [Fact]
    public async Task A_list_longer_than_a_batch_has_every_record_in_order_with_its_own_tasks_and_comments()
    {
        var slug = await Board(factory.Services);
        var plans = await Get($"/api/boards/{slug}/plans?derived=true");
        Assert.Equal(Enumerable.Range(1, Many).Select(i => $"PLAN-{i:000}"), plans.Select(p => (string)p!["id"]!));
        for (var i = 1; i <= Many; i++)
        {
            var p = plans[i - 1]!;
            Assert.Equal([$"first on PLAN-{i:000}", $"second on PLAN-{i:000}"], p["comments"]!.AsArray().Select(c => (string)c!["text"]!));
            Assert.Equal([$"TASK-{i * 2:000}", $"TASK-{i * 2 - 1:000}"], p["tasks"]!.AsArray().Select(t => (string)t!["id"]!));
            Assert.Equal($"note {i}", (string)p["tasks"]![0]!["progressNotes"]![0]!["text"]!);
        }
        var items = await Get($"/api/boards/{slug}/items");
        Assert.Equal(Enumerable.Range(1, Many).Select(i => $"second on SB-{i:000}"), items.Select(x => (string)x!["comments"]![1]!["text"]!));
    }

    /// <summary>A read with fields= skips what no field needs. What it does answer is what the full read says.</summary>
    [Theory]
    [InlineData("items", "id,open,column,plan,task,blockers,claimed,claimUntil")]
    [InlineData("items", "id,body")]
    [InlineData("items", "id,comments")]
    [InlineData("items", "title,stage,blockedBy,createdAt")]
    [InlineData("plans", "id,open,work")]
    [InlineData("plans", "id,comments")]
    [InlineData("plans", "id,tasks")]
    public async Task Fields_answers_as_the_full_read_does(string list, string fields)
    {
        var slug = await Board(factory.Services);
        var full = await Get($"/api/boards/{slug}/{list}?derived=true");
        var keys = fields.Split(',');
        foreach (var o in full) foreach (var k in o!.AsObject().Select(kv => kv.Key).Where(k => !keys.Contains(k)).ToList()) o.AsObject().Remove(k);
        var some = await Get($"/api/boards/{slug}/{list}?derived=true&fields={fields}");
        Assert.True(JsonNode.DeepEquals(full, some), $"{full[0]!.ToJsonString()}\nis not\n{some[0]!.ToJsonString()}");
    }

    [Fact]
    public async Task Many_reads_at_once_all_answer_on_a_small_pool()
    {
        var slug = await Board(factory.Services);
        var http = factory.CreateClient();
        var all = await Task.WhenAll(Enumerable.Range(0, 120).Select(i => http.GetAsync($"/api/boards/{slug}/{(i % 3 == 0 ? "config" : i % 3 == 1 ? "plans?derived=true" : "needs")}")));
        Assert.All(all, r => Assert.Equal(200, (int)r.StatusCode));
        var pool = new NpgsqlConnectionStringBuilder(factory.Services.GetRequiredService<NpgsqlDataSource>().ConnectionString);
        Assert.InRange(pool.MaxPoolSize, 1, 20);
    }

    /// <summary>A phone that sleeps in the middle of an answer. It took a place in HeavyReads for minutes, and three of them stopped every list.</summary>
    [Fact]
    public async Task Clients_that_stop_reading_do_not_hold_back_the_others()
    {
        await using var app = factory.WithWebHostBuilder(_ => { });
        app.UseKestrel(o => o.Listen(IPAddress.Loopback, 0));
        app.StartServer();
        var big = await Board(app.Services, bulk: 20_000); // about 1 MB, and noise does not compress
        var small = await Board(app.Services);
        // A small receive buffer, so the system does not take the answer in for the client.
        using var stuck = new HttpClient(new SocketsHttpHandler
        {
            ConnectCallback = async (c, ct) =>
            {
                var s = new Socket(SocketType.Stream, ProtocolType.Tcp) { ReceiveBufferSize = 4096 };
                await s.ConnectAsync(c.DnsEndPoint, ct);
                return new NetworkStream(s, ownsSocket: true);
            },
        }) { BaseAddress = app.ClientOptions.BaseAddress };
        var held = await Task.WhenAll(Enumerable.Range(0, HeavyReads.AtOnce * 2).Select(_ => stuck.GetAsync($"/api/boards/{big}/items", HttpCompletionOption.ResponseHeadersRead)));
        using var http = new HttpClient { BaseAddress = app.ClientOptions.BaseAddress, Timeout = TimeSpan.FromSeconds(10) };
        var list = await http.GetAsync($"/api/boards/{small}/plans");
        Assert.Equal(200, (int)list.StatusCode);
        foreach (var r in held) r.Dispose();
    }

    /// <summary>
    /// The other way round: a client that sends the headers of a prompt and then its body slowly, or never.
    /// It takes no place in HeavyReads before its body is here. Three of them stopped every list for 40 s.
    /// </summary>
    [Fact]
    public async Task Clients_that_stop_sending_do_not_hold_back_the_others()
    {
        await using var app = factory.WithWebHostBuilder(_ => { });
        app.UseKestrel(o => o.Listen(IPAddress.Loopback, 0));
        app.StartServer();
        var slug = await Board(app.Services);
        var body = """{"entityType":"item","entityId":"SB-001"}""";
        using var http = new HttpClient { BaseAddress = app.ClientOptions.BaseAddress, Timeout = TimeSpan.FromSeconds(3) };
        // Shorter than the 5 s after which Kestrel itself ends a request whose body does not come.
        async Task ListAnswers() => Assert.Equal(HttpStatusCode.OK, (await http.GetAsync($"/api/boards/{slug}/plans")).StatusCode);
        async Task<TcpClient> Headers(int length)
        {
            var c = new TcpClient();
            await c.ConnectAsync(IPAddress.Loopback, http.BaseAddress!.Port);
            await c.GetStream().WriteAsync(Encoding.ASCII.GetBytes($"POST /api/boards/{slug}/context/prompt HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n"));
            return c;
        }
        var stalled = await Task.WhenAll(Enumerable.Range(0, HeavyReads.AtOnce * 2).Select(_ => Headers(body.Length)));
        await Task.Delay(500); // the server has the headers
        await ListAnswers();

        // Half of them go away, and the others send the body after all: those get their prompt.
        foreach (var c in stalled[..HeavyReads.AtOnce]) c.Dispose();
        foreach (var c in stalled[HeavyReads.AtOnce..])
        {
            await c.GetStream().WriteAsync(Encoding.ASCII.GetBytes(body));
            var answer = await new StreamReader(c.GetStream()).ReadToEndAsync();
            Assert.StartsWith("HTTP/1.1 200", answer);
            Assert.Contains("SB-001", answer);
            c.Dispose();
        }

        // A refused body gives its answer and keeps no place.
        for (var i = 0; i < HeavyReads.AtOnce * 2; i++)
        {
            var bad = await http.PostAsync($"/api/boards/{slug}/context/prompt", new StringContent("not JSON"));
            Assert.Equal((HttpStatusCode.BadRequest, """{"error":"the body is not a JSON object"}"""), (bad.StatusCode, await bad.Content.ReadAsStringAsync()));
            using var big = await Headers(HeavyReads.MaxBody + 1);
            Assert.StartsWith("HTTP/1.1 413", await new StreamReader(big.GetStream()).ReadToEndAsync());
        }
        await ListAnswers();
    }

    /// <summary>Without this, only tools/memory-check.mjs sees that a route lost its limit.</summary>
    [Theory]
    [InlineData("POST", "context/prompt")]
    [InlineData("GET", "items")]
    [InlineData("GET", "items/archived")]
    [InlineData("GET", "designs")]
    [InlineData("GET", "plans")]
    [InlineData("GET", "sprints")]
    [InlineData("GET", "sprints/{key}")]
    [InlineData("GET", "needs")]
    [InlineData("GET", "triage")]
    public void A_route_that_loads_a_list_or_a_board_waits_its_turn(string method, string path)
    {
        var route = Assert.Single(
            factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>(),
            e => e.RoutePattern.RawText?.TrimStart('/') == $"api/boards/{{slug}}/{path}" && e.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods.Contains(method) == true
        );
        Assert.Equal(HeavyReads.Policy, route.Metadata.GetMetadata<EnableRateLimitingAttribute>()?.PolicyName);
    }
}
