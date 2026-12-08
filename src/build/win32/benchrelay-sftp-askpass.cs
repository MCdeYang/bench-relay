// BenchRelay graphical SFTP askpass relay. The secret exists only on the
// per-session pipe, then on OpenSSH's inherited stdout pipe.
using System;
using System.IO;
using System.IO.Pipes;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;

internal static class AskPass
{
    private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);

    private static int Main(string[] args)
    {
        var pipe = Environment.GetEnvironmentVariable("BENCHRELAY_SFTP_ASKPASS_PIPE");
        var token = Environment.GetEnvironmentVariable("BENCHRELAY_SFTP_ASKPASS_TOKEN");
        if (args.Length != 1 || args[0].Length > 4096 ||
            pipe == null || !Regex.IsMatch(pipe, @"\Abenchrelay-sftp-askpass-[0-9a-f]{32}\z") ||
            token == null || !Regex.IsMatch(token, @"\A[0-9a-f]{64}\z"))
            return 1;

        try
        {
            // Identification prevents a pipe server from impersonating this client.
            using (var channel = new NamedPipeClientStream(".", pipe, PipeDirection.InOut,
                PipeOptions.None, TokenImpersonationLevel.Identification))
            {
                channel.Connect(3000);
                using (var output = new StreamWriter(channel, Utf8, 1024, true))
                {
                    output.NewLine = "\n";
                    output.WriteLine(token);
                    output.WriteLine(Convert.ToBase64String(Utf8.GetBytes(args[0])));
                    output.Flush();
                }
                using (var input = new StreamReader(channel, Utf8, false, 1024, true))
                {
                    var encoded = input.ReadLine();
                    if (String.IsNullOrEmpty(encoded) || encoded.Length > 12000)
                        return 1;
                    var response = Convert.FromBase64String(encoded);
                    try
                    {
                        // Write UTF-8 bytes directly; the Windows console's code page
                        // must not corrupt non-ASCII passwords.
                        using (var stdout = Console.OpenStandardOutput())
                        {
                            stdout.Write(response, 0, response.Length);
                            stdout.WriteByte(10);
                            stdout.Flush();
                        }
                    }
                    finally { Array.Clear(response, 0, response.Length); }
                }
            }
            return 0;
        }
        catch { return 1; } // Never print prompts, secrets, or diagnostics into ssh.
    }
}
