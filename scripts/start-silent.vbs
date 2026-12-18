Option Explicit

Dim fso, shell, scriptDir, rootDir, batPath, envPath, host, port, baseUrl, healthUrl, i

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
rootDir = fso.GetParentFolderName(scriptDir)
batPath = fso.BuildPath(scriptDir, "start.bat")
envPath = fso.BuildPath(rootDir, "tweetvault.env.bat")

host = "127.0.0.1"
port = "8000"

' Read custom HOST/PORT from tweetvault.env.bat if present
If fso.FileExists(envPath) Then
  Dim envFile, line, trimmed
  Set envFile = fso.OpenTextFile(envPath, 1)
  Do Until envFile.AtEndOfStream
    line = Trim(envFile.ReadLine)
    If LCase(Left(line, 4)) = "set " Then
      trimmed = Replace(Mid(line, 5), """", "")
      If LCase(Left(trimmed, 5)) = "host=" Then
        host = Trim(Mid(trimmed, 6))
      ElseIf LCase(Left(trimmed, 5)) = "port=" Then
        port = Trim(Mid(trimmed, 6))
      End If
    End If
  Loop
  envFile.Close
End If

baseUrl = "http://" & host & ":" & port & "/"
healthUrl = "http://" & host & ":" & port & "/api/health"

Function IsBackendReady(url)
  On Error Resume Next
  Dim http
  Set http = CreateObject("MSXML2.XMLHTTP.6.0")
  http.Open "GET", url, False
  http.Send
  If Err.Number = 0 And http.Status = 200 Then
    IsBackendReady = True
  Else
    IsBackendReady = False
  End If
  Err.Clear
  On Error GoTo 0
End Function

' If already running, just open the web UI without spawning a duplicate server
If IsBackendReady(healthUrl) Then
  shell.Run baseUrl, 1, False
  WScript.Quit 0
End If

' Launch start.bat completely hidden (0 = SW_HIDE) with --no-browser so no cmd window appears
shell.Run "cmd.exe /c """"" & batPath & """ --no-browser""", 0, False

' Wait quietly until backend responds (up to 60s for first-time setup/build)
For i = 1 To 120
  WScript.Sleep 500
  If IsBackendReady(healthUrl) Then
    shell.Run baseUrl, 1, False
    WScript.Quit 0
  End If
Next

MsgBox "TweetVault did not start within 60 seconds. Please double-click scripts\start.bat directly to view the console log.", vbExclamation, "TweetVault"
