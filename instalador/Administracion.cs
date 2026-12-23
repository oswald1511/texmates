#if LOCAL
using System;
using System.Drawing;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

sealed class Administracion : UserControl {
    public sealed class Uso {
        public long bytes { get; set; }
        public long limit { get; set; }
        public string failure { get; set; }
    }
    public sealed class Proyecto {
        public string id { get; set; }
        public string name { get; set; }
        public long documents { get; set; }
        public long images { get; set; }
        public int users { get; set; }
    }
    public sealed class Resumen {
        public Proyecto[] projects { get; set; }
        public int maxProjects { get; set; }
        public Uso storage { get; set; }
        public Uso packages { get; set; }
    }
    public Func<string,bool> Send;
    readonly Label totals = new Label { UseMnemonic=false };
    readonly Button manage = new Button { Text="Administrar proyectos", Enabled=false };
    readonly Timer timer = new Timer { Interval=10000 };
    readonly Form window = new Form { Text="Texmates · Administrar proyectos", StartPosition=FormStartPosition.CenterParent,
        FormBorderStyle=FormBorderStyle.FixedDialog, MaximizeBox=false, MinimizeBox=false,
        ClientSize=new Size(680,450), BackColor=Color.White };
    readonly ListView list = new ListView { View=View.Details, FullRowSelect=true, MultiSelect=false, HideSelection=false };
    readonly Label prompt = new Label { UseMnemonic=false };
    readonly TextBox confirm = new TextBox { MaxLength=80, Enabled=false };
    readonly Button remove = new Button { Text="Eliminar proyecto", Enabled=false, ForeColor=Color.DarkRed };
    readonly Button refresh = new Button { Text="Actualizar" };
    readonly Label notice = new Label { UseMnemonic=false };
    bool busy, deleting;
    Proyecto Selected { get { return list.SelectedItems.Count==1 ? (Proyecto)list.SelectedItems[0].Tag : null; } }

    public Administracion() {
        totals.SetBounds(0,0,428,80);
        manage.SetBounds(0,84,428,38);
        Controls.AddRange(new Control[]{totals,manage});
        list.SetBounds(20,58,640,202);
        list.Columns.Add("Proyecto",245);
        list.Columns.Add("Referencia",95);
        list.Columns.Add("Docs.",95);
        list.Columns.Add("Imágenes",100);
        list.Columns.Add("En línea",80);
        notice.SetBounds(20,16,506,40);
        refresh.SetBounds(535,12,125,34);
        prompt.SetBounds(20,264,640,86);
        confirm.SetBounds(20,355,450,28);
        remove.SetBounds(484,350,176,37);
        var close = new Button { Text="Cerrar", DialogResult=DialogResult.Cancel };
        close.SetBounds(535,400,125,34);
        window.CancelButton=close;
        window.Controls.AddRange(new Control[]{notice,refresh,list,prompt,confirm,remove,close});
        manage.Click += delegate {
            window.Font=Font;
            list.SelectedItems.Clear();
            Selection();
            Request("LIST");
            window.ShowDialog(FindForm());
        };
        refresh.Click += delegate { Request("LIST"); };
        list.SelectedIndexChanged += delegate { Selection(); };
        confirm.TextChanged += delegate { Check(); };
        remove.Click += delegate {
            var p=Selected;
            if(p==null || busy || confirm.Text!=p.name) return;
            Request("DELETE "+p.id+" "+Convert.ToBase64String(Encoding.UTF8.GetBytes(confirm.Text)));
        };
        timer.Tick += delegate { if(Visible && !window.Visible) Request("LIST"); };
    }
    void Check() {
        remove.Enabled=!busy && Selected!=null && confirm.Text==Selected.name;
    }
    void Selection() {
        var p=Selected;
        confirm.Clear();
        confirm.Enabled=p!=null && !busy;
        prompt.Text=p==null ? "Seleccioná un proyecto. La referencia distingue proyectos con el mismo nombre." :
            "Se eliminarán los archivos y el historial para todos. Esta acción es irreversible.\nEscribí el nombre exacto para confirmar:\n"+p.name;
        Check();
    }
    void Request(string command) {
        if(busy) return;
        deleting=command.StartsWith("DELETE ");
        busy=true;
        refresh.Enabled=list.Enabled=confirm.Enabled=remove.Enabled=false;
        notice.Text=deleting ? "Eliminando…" : "Actualizando…";
        if(!Send(command)) Receive("ERROR");
    }
    public void Start() { manage.Enabled=true; timer.Start(); Request("LIST"); }
    public void Finish() {
        timer.Stop();
        if(window.Visible) window.Close();
        Visible=false;
    }
    protected override void Dispose(bool disposing) {
        if(disposing) { timer.Dispose(); window.Dispose(); }
        base.Dispose(disposing);
    }
    static string SizeText(long bytes) {
        if(bytes==0) return "0 B";
        if(bytes<1024) return bytes+" B";
        return bytes<1048576 ? (bytes/1024.0).ToString("0.0")+" KiB" : (bytes/1048576.0).ToString("0.0")+" MiB";
    }
    public void Receive(string payload) {
        busy=false;
        refresh.Enabled=true;
        list.Items.Clear();
        Selection();
        try {
            if(payload=="CONFLICT") { notice.Text="El proyecto cambió. Actualizá la lista."; return; }
            if(payload=="ERROR") throw new FormatException();
            var s=new JavaScriptSerializer().Deserialize<Resumen>(Encoding.UTF8.GetString(Convert.FromBase64String(payload)));
            long images=0;
            int users=0;
            foreach(var p in s.projects) {
                images+=p.images;
                users+=p.users;
                list.Items.Add(new ListViewItem(new string[]{p.name,p.id.Substring(p.id.Length-8),
                    SizeText(p.documents),SizeText(p.images),p.users.ToString()}) { Tag=p });
            }
            list.Enabled=true;
            string warning=s.storage.failure=="quota" ? "Cuota agotada. Eliminá proyectos para liberar espacio." :
                s.storage.failure=="disk" ? "Error de disco. Revisá el almacenamiento antes de continuar." : "";
            totals.Text=String.Format("Proyectos: {0}/{1}     Sesiones en línea: {2}\nDocumentos: {3} / {4}     Imágenes: {5}\nPaquetes (estimado): {6:0.0} / {7:0} MB\n{8}",
                s.projects.Length,s.maxProjects,users,SizeText(s.storage.bytes),SizeText(s.storage.limit),SizeText(images),
                s.packages.bytes/1e6,s.packages.limit/1e6,warning);
            notice.Text=warning!="" ? warning : deleting ? "Proyecto eliminado. Espacio disponible actualizado." :
                s.projects.Length==0 ? "Todavía no hay proyectos." : "Proyectos compartidos en esta PC";
        } catch(Exception) {
            totals.Text=notice.Text="No se pudo actualizar la administración. Volvé a intentarlo.";
        }
    }
}
#endif
