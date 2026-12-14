using System;
using System.Text.Json;
using HH.Desktop.Windows;

static void Check(bool value)
{
    if (!value) throw new Exception("Unexpected pet approval behavior");
}

static PetApproval? Item(string conversation = "side-1", string run = "run_1", bool requiresAction = true) =>
    PetApproval.FromItem(JsonSerializer.SerializeToElement(new {
        conversationId = conversation, runId = run, approvalId = "approval", kind = "approval", requiresAction
    }));

var approval = Item()!;
Check(Item("../other") == null && Item(run: "run&extra") == null && Item(requiresAction: false) == null);
Check(approval.Lookup == "/hh-api/v1/chat/conversations/side-1/approvals?runId=run_1");
Check(approval.Path == "/hh-api/v1/chat/conversations/side-1/approvals");
var action = JsonSerializer.SerializeToElement(approval.AllowOnce);
Check(action.GetProperty("decision").GetString() == "allow" && action.GetProperty("runId").GetString() == "run_1" &&
      action.GetProperty("approvalId").GetString() == "approval" && action.GetPropertyCount() == 3);

string? Context(object details, string kind = "command", bool english = true, string runId = "run_1",
    string id = "approval", string source = "native", string scope = "run", string continuation = "same-run") =>
    approval.Context(JsonSerializer.SerializeToElement(new {
        runId, requests = new[] { new { id, kind, details, source, scope, continuation } }
    }), english);

var command = new { command = "pwd", cwd = "/tmp", reason = "Check location" };
Check(Context(command) == "Run command: pwd\nDirectory: /tmp\nReason: Check location");
Check(Context(command, english: false) == "执行命令：pwd\n目录：/tmp\n原因：Check location");
var app = new { operation = "computer-use", appName = "Notes", appId = "example.notes", persistable = true };
Check(Context(app, "tool") == "Allow control of Notes (example.notes) once");
Check(Context(app, "tool", false) == "允许本次操作应用 Notes（example.notes）");
Check(Context(new { operation = "computer-use", appName = "Notes" }, "tool") == null);
Check(Context(new { operation = "computer-use", appName = "Notes", appId = "example.notes", input = "x" }, "tool") == null);
Check(Context(command, id: "other") == null && Context(command, runId: "other") == null);
Check(Context(command, "file-change") == null && Context(command, scope: "session") == null);
Check(Context(command, source: "plugin") == null && Context(command, continuation: "new-run") == null);
Check(Context(new { command = "pwd", roots = new[] { "/tmp" } }) == null);
Check(Context(new { command = "pwd", reason = " " }) == null);
Check(Context(new { command = "pwd\nls" }) == null && Context(new { command = "pwd\u202els" }) == null);
Check(Context(new { command = new string('长', 54) }) == null);
Check(Context(new { command = new string('x', 160), cwd = new string('y', 40) }) == null);
Check(approval.Context(default, true) == null);
