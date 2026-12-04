using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using PmBoard.Api.Data;

namespace PmBoard.Api.Boards;

/// <summary>
/// The item fields DD-043 adds: labels, the exploring flag and the link to a plan task (taskId).
/// They live in records.fields, as 0.x keeps a field it does not know, and an item without them
/// reads as before: an empty list, false and null are not stored.
/// </summary>
public static class ItemExtras
{
    public static readonly string[] Names = ["labels", "exploring", "taskId"];

    /// <summary>Applies the fields that <paramref name="b"/> has. A message on a bad value, else null.</summary>
    public static async Task<string?> Apply(Write w, JsonObject fields, JsonObject b)
    {
        if (b.ContainsKey("labels"))
        {
            Js.CoerceArray(b, "labels");
            if (b["labels"] is not JsonArray a || a.Any(x => x?.GetValueKind() != JsonValueKind.String))
            {
                return "labels must be a list of words";
            }
            var labels = Labels(a.Select(x => (string)x!));
            if (labels.Count == 0) fields.Remove("labels");
            else fields["labels"] = new JsonArray(labels.Select(l => (JsonNode)l).ToArray());
        }
        if (b.ContainsKey("exploring"))
        {
            if (Flag(b["exploring"]) is not { } on) return "exploring must be true or false";
            if (on) fields["exploring"] = true;
            else fields.Remove("exploring");
        }
        if (b.ContainsKey("taskId"))
        {
            var task = Js.Truthy(b["taskId"]) ? Js.Text(b["taskId"]) : null;
            if (task is null)
            {
                fields.Remove("taskId");
            }
            else
            {
                var exists = await w.Db.Records.AnyAsync(r => r.BoardId == w.Board.Id && r.Kind == RecordKind.Task && r.Key == task && r.ArchivedAt == null);
                if (!exists) return $"{task} is not a task on this board";
                fields["taskId"] = task;
            }
        }
        return null;
    }

    /// <summary>Lowercase, trimmed, each once, in the order given.</summary>
    public static List<string> Labels(IEnumerable<string> words) =>
        words.Select(l => l.Trim().ToLowerInvariant()).Where(l => l.Length > 0).Distinct().ToList();

    /// <summary>true or false, as JSON or as the text a CLI flag sends. Null for anything else.</summary>
    public static bool? Flag(JsonNode? v) =>
        v?.GetValueKind() switch
        {
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            JsonValueKind.String when (string)v! is "true" or "false" => (string)v! == "true",
            _ => null,
        };
}
