using System;
using System.Collections.Generic;
using System.Linq;
using HH.Desktop.Windows;

var catalog = new WindowsNotificationAppCatalog("HH.Fixture");
var selected = new HashSet<string>();
catalog.Add("example.desktop", "Team Chat");
catalog.Add("example.package!App", "Team Chat");
catalog.Add("hh.fixture!App", "Self");
catalog.Add(" ", "No ID");
var installed = catalog.Ordered(selected).ToArray();
if (installed.Length != 2 || installed.Any(app => !app.Matches("CHAT")) ||
    installed.Single(app => app.Matches("DESKTOP")).Id != "example.desktop")
    throw new Exception("Installed apps should be searchable by name or ID without any visible toasts");

// A toast can have a different display name. A saved source may no longer be installed.
catalog.Add("example.desktop", "Team Chat (work)");
catalog.Add("example.saved", "Zebra");
selected.Add("example.saved");
var merged = catalog.Ordered(selected).ToArray();
if (merged.Length != 3 || merged[0].Id != "example.saved" ||
    merged.Single(app => app.Id == "example.desktop").Name != "Team Chat (work)")
    throw new Exception("Sources should merge by exact ID and keep saved selections first");
