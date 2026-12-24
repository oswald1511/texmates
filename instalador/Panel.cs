using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

sealed class PanelTexmates : Form {
#if LOCAL
    readonly Administracion admin = new Administracion();
#endif
    readonly NotifyIcon tray = new NotifyIcon();
    readonly Label state = new Label(), detail = new Label(), hint = new Label();
    readonly Button open = new Button(), stop = new Button();
    readonly Process server = new Process();
    readonly ToolStripMenuItem editor = new ToolStripMenuItem("Abrir editor");
    string address, authorization, error;
    bool finished, stopping;

    [STAThread]
    static void Main() {
        Application.EnableVisualStyles();
        Application.Run(new PanelTexmates());
    }

    string dir = AppDomain.CurrentDomain.BaseDirectory;
    PanelTexmates() {
        Text = "Texmates";
#if LOCAL
        Text = "Texmates Nativo · Experimental";
#endif
        Font = new Font("Segoe UI", 10);
        BackColor = Color.White;
        ForeColor = Color.FromArgb(30,42,60);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        ClientSize = new Size(480,260);
        state.Font = new Font(Font.FontFamily, 16, FontStyle.Bold);
        state.SetBounds(24,20,438,42);
        detail.SetBounds(26,67,428,74);
        open.SetBounds(26,147,190,40);
        stop.SetBounds(263,147,190,40);
        open.FlatStyle = FlatStyle.Flat;
        open.BackColor = Color.FromArgb(22,103,88);
        open.ForeColor = Color.White;
        open.Text = "Abrir editor";
        open.Enabled = editor.Enabled = false;
        stop.Text = "Detener y salir";
        hint.Text = "Cerrar esta ventana o el navegador mantiene el servidor activo.";
        hint.SetBounds(26,203,428,50);
        Controls.AddRange(new Control[]{state,detail,open,stop,hint});
#if LOCAL
        admin.SetBounds(26,254,428,126);
        admin.Visible = false;
        Controls.Add(admin);
        admin.Send = command => {
            if(stopping || finished || server.HasExited) return false;
            try { server.StandardInput.WriteLine(command); return true; }
            catch(IOException) { return false; }
        };
#endif
        var menu = new ContextMenuStrip();
        menu.Items.Add("Mostrar Texmates",null,delegate { Restore(); });
        menu.Items.Add(editor);
        menu.Items.Add("Detener y salir",null,delegate { StopServer(); });
        tray.ContextMenuStrip = menu;
        tray.Icon = Icon;
        tray.DoubleClick += delegate { Restore(); };
        open.Click += delegate { Browse(authorization ?? address); };
        editor.Click += delegate { Browse(address); };
        stop.Click += delegate { StopServer(); };
        Resize += delegate { if(WindowState == FormWindowState.Minimized) Hide(); };
        FormClosing += (s,e) => {
            if(!finished && e.CloseReason == CloseReason.UserClosing) {
                e.Cancel = true;
                Hide();
            }
        };
        FormClosed += delegate { tray.Dispose(); server.Dispose(); };
        Shown += delegate { StartServer(); };
    }

    void Restore() { Show(); WindowState = FormWindowState.Normal; Activate(); }
    void Status(string title,string message) {
        hint.Visible = !finished && !stopping;
        state.Text = title;
        detail.Text = message;
        tray.Text = "Texmates · " + title;
        tray.Visible = true;
    }
    Action<string> launchBrowser = url => Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
    void Browse(string url) {
        if(url == null) return;
        try { launchBrowser(url); }
        catch { MessageBox.Show(this,"No se pudo abrir el navegador predeterminado."); }
    }
    void StartServer() {
#if LOCAL
        Status("Iniciando Texmates","Preparando la conexión con Tailscale…");
        string script = "nativo.mjs compartir";
#else
        Status("Iniciando servidor","Preparando la conexión con Tailscale…");
        string script = "texmates.mjs panel";
#endif
        server.StartInfo = new ProcessStartInfo(Path.Combine(dir,"node.exe"),script) {
            WorkingDirectory = dir, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
        };
        server.OutputDataReceived += Receive;
        server.ErrorDataReceived += Receive;
        try {
            server.Start();
            server.BeginOutputReadLine();
            server.BeginErrorReadLine();
            System.Threading.ThreadPool.QueueUserWorkItem(delegate {
                server.WaitForExit();
                BeginInvoke(new Action(Exited));
            });
        } catch { error = "No se pudo iniciar Texmates. Revisá la instalación."; Exited(); }
    }
    void Receive(object sender,DataReceivedEventArgs e) {
        if(e.Data != null) BeginInvoke(new Action<string>(Message),e.Data.Trim());
    }
    void Message(string line) {
        if(stopping || finished) return;
        if(line.StartsWith("[ERROR] ")) error = line.Substring(8);
#if LOCAL
        if(line.StartsWith("PANEL ")) { admin.Receive(line.Substring(6)); return; }
        var auth = Regex.Match(line,@"^AUTORIZAR (SESION|FUNNEL) (https://(?:login|controlplane)\.tailscale\.com/[a-zA-Z0-9./?=_&%-]+)$");
        if(address == null && auth.Success) {
            bool login = auth.Groups[1].Value == "SESION";
            authorization = auth.Groups[2].Value;
            open.Text = login ? "Iniciar sesión" : "Autorizar Funnel";
            open.Enabled = true;
            Status("Falta autorización",login ? "Iniciá sesión en Tailscale desde el navegador." :
                "Autorizá la publicación en Internet en Tailscale. Tenés hasta cinco minutos.");
        } else if(line == "CONECTADO" && address == null) {
            authorization = null;
            open.Enabled = false;
            Status("Tailscale conectado","Preparando el editor.");
        } else if(Regex.IsMatch(line,@"^COMPARTIENDO https://[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:8443$")) {
            authorization = null;
            open.Text = "Abrir editor";
            address = line.Substring("COMPARTIENDO ".Length);
            Status("Compartiendo",address + "\nCualquiera con esta dirección puede crear proyectos en tu PC.");
            open.Enabled = editor.Enabled = true;
            ClientSize = new Size(480,396);
            admin.Visible = true;
            admin.Start();
            Browse(address);
        } else if(line == "RECONECTANDO" && address != null) {
            Status("Reconectando","Esperando que vuelva el enlace de Tailscale. El servidor sigue abierto.");
            open.Enabled = editor.Enabled = false;
        } else if(line == "RECONECTADO" && address != null) {
            Status("Compartiendo",address + "\nCualquiera con esta dirección puede crear proyectos en tu PC.");
            open.Enabled = editor.Enabled = true;
        } else if(line.StartsWith("[..] ")) detail.Text = line.Substring(5);
#else
        if(Regex.IsMatch(line,@"^ONLINE https://[a-zA-Z0-9.-]+\.ts\.net$")) {
            address = line.Substring(7);
            authorization = null;
            Status("Compartiendo",address + "\nCompartí el enlace de cada proyecto desde el editor.");
            open.Text = "Abrir editor";
            open.Enabled = editor.Enabled = true;
            Browse(address);
        } else if(address == null) {
            var match = Regex.Match(line,@"https://(?:login|controlplane)\.tailscale\.com/[a-zA-Z0-9./?=_&%-]+");
            if(match.Success) {
                authorization = match.Value;
                open.Text = "Autorizar Tailscale";
                open.Enabled = true;
                Status("Falta autorización","Abrí Tailscale y autorizá la conexión para compartir.");
            } else if(authorization == null && line.StartsWith("[..] ")) {
                detail.Text = line.Substring(5).Replace("Ctrl+C para cancelar.","");
            }
        }
#endif
    }
    void StopServer() {
        if(finished) { Close(); return; }
        if(stopping) return;
        stopping = true;
#if LOCAL
        admin.Finish();
#endif
        Restore();
        Status("Cerrando servidor","Guardando los cambios y cerrando la conexión…");
        stop.Enabled = open.Enabled = editor.Enabled = false;
        try { server.StandardInput.Close(); } catch(IOException) {}
    }
    void Exited() {
        finished = true;
#if LOCAL
        admin.Finish();
#endif
        if(stopping) { Close(); return; }
        Restore();
        Status("Servidor detenido",error ?? "Se interrumpió la conexión. Volvé a abrir Texmates.");
        stop.Text = "Salir";
        open.Enabled = editor.Enabled = false;
    }
}
