Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
' Set working directory to the script's folder
WshShell.CurrentDirectory = fso.GetParentFolderName(WScript.ScriptFullName)

' Forward any command-line arguments (e.g. --hidden --mini) to Electron
extraArgs = ""
For i = 0 To WScript.Arguments.Count - 1
  extraArgs = extraArgs & " " & WScript.Arguments(i)
Next

' Run electron in production mode, 0 means hide console window
WshShell.Run "cmd /c set NODE_ENV=production && .\node_modules\.bin\electron.cmd ." & extraArgs, 0, False
