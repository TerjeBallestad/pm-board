using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PmBoard.Api.Data.Migrations
{
    /// <summary>
    /// The triage heap (captures) and questions to Terje (DD-043). A question asked or answered
    /// notifies board_changes as an update of its record, as a comment does, so the dashboard's
    /// needs you stays current. Captures notify nothing: the dashboard never shows them.
    /// </summary>
    public partial class CapturesAndQuestions : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "captures",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    board_id = table.Column<Guid>(type: "uuid", nullable: false),
                    key = table.Column<string>(type: "text", nullable: false),
                    text = table.Column<string>(type: "text", nullable: false),
                    repo = table.Column<string>(type: "text", nullable: true),
                    branch = table.Column<string>(type: "text", nullable: true),
                    session = table.Column<string>(type: "text", nullable: true),
                    plan_key = table.Column<string>(type: "text", nullable: true),
                    task_key = table.Column<string>(type: "text", nullable: true),
                    author = table.Column<string>(type: "text", nullable: true),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    resolved_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    resolved_by = table.Column<string>(type: "text", nullable: true),
                    outcome = table.Column<string>(type: "text", nullable: true),
                    target_key = table.Column<string>(type: "text", nullable: true),
                    reason = table.Column<string>(type: "text", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_captures", x => x.id);
                    table.CheckConstraint("ck_captures_outcome", "outcome IS NULL OR outcome IN ('item', 'comment', 'task', 'drop')");
                    table.CheckConstraint("ck_captures_resolved", "(resolved_at IS NULL) = (outcome IS NULL)");
                    table.ForeignKey(
                        name: "fk_captures_boards_board_id",
                        column: x => x.board_id,
                        principalTable: "boards",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "questions",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    board_id = table.Column<Guid>(type: "uuid", nullable: false),
                    key = table.Column<string>(type: "text", nullable: false),
                    record_id = table.Column<Guid>(type: "uuid", nullable: false),
                    text = table.Column<string>(type: "text", nullable: false),
                    author = table.Column<string>(type: "text", nullable: true),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    answer = table.Column<string>(type: "text", nullable: true),
                    answered_by = table.Column<string>(type: "text", nullable: true),
                    answered_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_questions", x => x.id);
                    table.CheckConstraint("ck_questions_answered", "(answered_at IS NULL) = (answer IS NULL)");
                    table.ForeignKey(
                        name: "fk_questions_boards_board_id",
                        column: x => x.board_id,
                        principalTable: "boards",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_questions_records_record_id",
                        column: x => x.record_id,
                        principalTable: "records",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "ix_captures_board_id",
                table: "captures",
                column: "board_id",
                filter: "resolved_at IS NULL");

            migrationBuilder.CreateIndex(
                name: "ix_captures_board_id_key",
                table: "captures",
                columns: new[] { "board_id", "key" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "ix_questions_board_id",
                table: "questions",
                column: "board_id",
                filter: "answered_at IS NULL");

            migrationBuilder.CreateIndex(
                name: "ix_questions_board_id_key",
                table: "questions",
                columns: new[] { "board_id", "key" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "ix_questions_record_id",
                table: "questions",
                column: "record_id");

            migrationBuilder.Sql(
                """
                CREATE FUNCTION questions_changed() RETURNS trigger LANGUAGE plpgsql AS $$
                DECLARE
                  r records;
                BEGIN
                  SELECT * INTO r FROM records WHERE id = COALESCE(NEW.record_id, OLD.record_id);
                  IF FOUND THEN
                    PERFORM notify_board_change(r.board_id, r, 'update');
                  END IF;
                  RETURN NULL;
                END $$;

                CREATE TRIGGER questions_changed AFTER INSERT OR UPDATE OR DELETE ON questions
                  FOR EACH ROW EXECUTE FUNCTION questions_changed();
                """
            );
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("DROP TRIGGER questions_changed ON questions; DROP FUNCTION questions_changed();");

            migrationBuilder.DropTable(
                name: "captures");

            migrationBuilder.DropTable(
                name: "questions");
        }
    }
}
