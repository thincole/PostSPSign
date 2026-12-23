Dim sh, fso, scriptDir, nodeExe, nodeCmd, rc
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
nodeExe = "C:\Program Files\nodejs\node.exe"
If Not fso.FileExists(nodeExe) Then nodeExe = "node"
nodeCmd = """" & nodeExe & """ """ & scriptDir & "\backup-master-daily.js"""
rc = sh.Run(nodeCmd, 0, True)
WScript.Quit rc
