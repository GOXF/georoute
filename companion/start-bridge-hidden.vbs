' Silent background launcher for GeoRoute Companion Bridge on Windows.
' Optional: create a shortcut to this script in shell:startup for auto-start on login.
Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
WshShell.Run "node """ & scriptDir & "\mihomo-bridge.mjs""", 0, False
