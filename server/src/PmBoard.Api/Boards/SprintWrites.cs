using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using PmBoard.Api.Data;

namespace PmBoard.Api.Boards;

/// <summary>pm-board-cli api/sprints.js, the write side, per board.</summary>
public static class SprintWrites
{
    public static void MapSprintWrites(this RouteGroupBuilder g)
    {
        g.MapPost("/sprints", (string slug, HttpRequest req, BoardDb db) => Write.Run(req, db, slug, Create));
        g.MapPost(
            "/sprints/{key}/comments",
            (string slug, string key, HttpRequest req, BoardDb db) => Write.Run(req, db, slug, w => w.Comment(RecordKind.Sprint, key, touch: false))
        );
        g.MapPatch("/sprints/{key}", (string slug, string key, HttpRequest req, BoardDb db) => Write.Run(req, db, slug, w => Patch(w, key)));
    }

    private static async Task<IResult> Create(Write w)
    {
        var b = w.Body;
        if (!Js.Truthy(b["name"])) return Write.Error(400, "name required");
        var (key, _) = await w.NextKey("SPRINT");
        var r = Write.NewRecord(w.Board, RecordKind.Sprint, key);
        r.Title = Js.Text(b["name"])!;
        r.Body = Js.Truthy(b["body"]) ? Js.Text(b["body"]) : "";
        r.Status = "active";
        r.CreatedAt = w.Now;
        // A sprint has no updatedAt in 0.x.
        Write.SetFields(
            r,
            new JsonObject
            {
                ["problemStatement"] = Js.Truthy(b["problemStatement"]) ? b["problemStatement"]!.DeepClone() : "",
                ["completedAt"] = null,
            }
        );
        w.Db.Records.Add(r);
        return Write.Json(await w.Shape(r), 201);
    }

    private static async Task<IResult> Patch(Write w, string key)
    {
        var r = await w.Lock(RecordKind.Sprint, key);
        if (r is null) return ReadRoutes.NotFound();
        var b = w.Body;
        if (w.Unknown("a project", "name", "problemStatement", "body", "bodyPrepend", "bodyAppend", "bodyBase", "force", "status") is { } unknown)
        {
            return unknown;
        }
        if (BodyGuard.Apply(w, r) is { } refused) return refused;
        var fields = Write.Fields(r);
        if (Js.Has(b, "name")) r.Title = Js.Text(b["name"]) ?? "";
        if (Js.Has(b, "problemStatement")) fields["problemStatement"] = b["problemStatement"]?.DeepClone();
        if (Js.Has(b, "status")) r.Status = Js.Text(b["status"]);
        if (b["status"]?.GetValueKind() == JsonValueKind.String && (string)b["status"]! == "completed")
        {
            fields["completedAt"] = V0Json.Time(w.Now);
            // Completing a project closes its open items. 0.x sets doneAt but not updatedAt, and keeps claims.
            // 0.x also made a closed item done; closed is not open anywhere (DD-044, point 7).
            var items = await w.Db.Records.FromSql(
                    $"SELECT * FROM records WHERE board_id = {w.Board.Id} AND kind = 'item' AND sprint_key = {key} AND archived_at IS NULL AND stage IS DISTINCT FROM 'done' FOR UPDATE"
                )
                .AsAsyncEnumerable()
                .ToListAsync();
            foreach (var item in items.Where(BoardFacts.IsOpen))
            {
                item.Stage = "done";
                item.DoneAt = w.Now;
            }
        }
        Write.SetFields(r, fields);
        return Write.Json(await w.Shape(r));
    }
}
