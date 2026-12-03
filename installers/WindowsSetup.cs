using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Windows.Forms;

internal static class WindowsSetup
{
    private const string Title = "CODEX-MCP-FOR-AGY Setup";

    [STAThread]
    private static int Main(string[] args)
    {
        bool interactive = args.Length == 0;
        try
        {
            if (args.Length == 2 && args[0] == "--extract")
            {
                ExtractPackage(args[1]);
                return 0;
            }

            if (!interactive && (args.Length != 1 || args[0] != "--install"))
                throw new ArgumentException("Usage: Setup [--install | --extract NEW_DIRECTORY]");

            string agy = FindAgy();
            if (interactive && MessageBox.Show(
                "为当前 Windows 用户安装 Antigravity 插件？\nInstall the Antigravity plugin for this Windows account?",
                Title, MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK)
                return 0;

            string temp = Path.GetFullPath(Path.GetTempPath());
            string staging = Path.Combine(temp, "codex-mcp-for-agy-setup-" + Guid.NewGuid().ToString("N"));
            try
            {
                ExtractPackage(staging);
                Install(agy, staging);
            }
            finally
            {
                if (String.Equals(Path.GetDirectoryName(staging), temp.TrimEnd(Path.DirectorySeparatorChar),
                    StringComparison.OrdinalIgnoreCase) && Directory.Exists(staging)
                    && (File.GetAttributes(staging) & FileAttributes.ReparsePoint) == 0)
                    Directory.Delete(staging, true);
            }

            if (interactive)
                MessageBox.Show(
                    "安装完成。请确认 Node.js 22+、Codex CLI 和 Git 可用，并重新打开 Antigravity。\nInstalled. Make sure Node.js 22+, Codex CLI, and Git are available, then reopen Antigravity.",
                    Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
            return 0;
        }
        catch (Exception error)
        {
            if (interactive)
                MessageBox.Show(error.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            else
                Console.Error.WriteLine(error.Message);
            return 1;
        }
    }

    private static string FindAgy()
    {
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string preferred = Path.Combine(local, "agy", "bin", "agy.exe");
        if (File.Exists(preferred)) return preferred;

        foreach (string entry in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator))
        {
            string directory = entry.Trim().Trim('"');
            if (!Path.IsPathRooted(directory)) continue;
            string path = Path.Combine(directory, "agy.exe");
            if (File.Exists(path)) return path;
        }

        throw new FileNotFoundException("请先安装 Antigravity CLI（agy）。\nInstall Antigravity CLI (agy) first.");
    }

    private static void Install(string agy, string package)
    {
        using (var process = new Process())
        {
            process.StartInfo = new ProcessStartInfo(agy, "plugin install .")
            {
                WorkingDirectory = package,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            process.Start();
            var output = process.StandardOutput.ReadToEndAsync();
            var errors = process.StandardError.ReadToEndAsync();
            process.WaitForExit();
            if (process.ExitCode != 0)
                throw new InvalidOperationException(
                    "请关闭 Antigravity 后重试。\nClose Antigravity and try again.\n\n"
                    + (errors.Result + "\n" + output.Result).Trim());
        }
    }

    private static void ExtractPackage(string destination)
    {
        string directory = Path.GetFullPath(destination);
        if (Directory.Exists(directory) || File.Exists(directory))
            throw new IOException("The extraction destination must be a new directory.");

        string root = directory.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        Directory.CreateDirectory(directory);
        using (Stream payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("SetupPayload.zip"))
        using (var zip = new ZipArchive(payload, ZipArchiveMode.Read))
        {
            foreach (ZipArchiveEntry entry in zip.Entries)
            {
                string path = Path.GetFullPath(Path.Combine(directory, entry.FullName));
                if (!path.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                    throw new IOException("Invalid path in installer bundle: " + entry.FullName);
                if (String.IsNullOrEmpty(entry.Name))
                {
                    Directory.CreateDirectory(path);
                    continue;
                }

                Directory.CreateDirectory(Path.GetDirectoryName(path));
                using (Stream source = entry.Open())
                using (FileStream output = File.Open(path, FileMode.CreateNew, FileAccess.Write))
                    source.CopyTo(output);
            }
        }
    }
}
