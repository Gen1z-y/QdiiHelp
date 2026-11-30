using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal sealed class FundPanel : Form
{
    const int ArrowWidth = 24;
    const int ArrowHeight = 44;
    const int HeaderHeight = 54;
    const int FooterHeight = 30;
    const int SlideMilliseconds = 185;
    const int MouseLowLevel = 14;
    static readonly Color Ink = Color.FromArgb(26, 45, 58);
    static readonly Color Muted = Color.FromArgb(79, 101, 115);
    static readonly Color Accent = Color.FromArgb(16, 102, 103);
    static readonly Color GainInk = Color.FromArgb(160, 18, 43);
    static readonly Color GainBackground = Color.FromArgb(255, 227, 232);
    static readonly Color LossInk = Color.FromArgb(0, 91, 55);
    static readonly Color LossBackground = Color.FromArgb(218, 246, 230);

    readonly Button arrow, refresh;
    readonly Panel surface;
    readonly TableLayoutPanel table;
    readonly Label footer;
    readonly ToolTip tips = new ToolTip();
    readonly Action load;
    readonly Timer animation = new Timer { Interval = 15 };
    readonly Stopwatch animationClock = new Stopwatch();
    readonly MouseHook mouseHook;
    IntPtr outsideHook;
    Font rowFont, returnFont, detailFont;
    double reveal, slideFrom;
    bool outsideClickQueued;
    FundPanelItem[] items = new FundPanelItem[0];
    int tableRowCount = 1;
    bool hasSnapshot;

    public bool Expanded { get; private set; }

    public FundPanel(Action load, Action refreshData, Action openPage)
    {
        this.load = load;
        mouseHook = HandleMouse;
        animation.Tick += (s, e) => Animate();
        Text = "QdiiHelp 基金面板";
        FormBorderStyle = FormBorderStyle.None;
        ControlBox = false;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;

        arrow = MakeButton("‹", "展开基金面板", Accent);
        arrow.Font = new Font(Font.FontFamily, 16, FontStyle.Bold);
        arrow.Click += (s, e) => SetExpanded(!Expanded);
        tips.SetToolTip(arrow, arrow.AccessibleName);
        Controls.Add(arrow);

        surface = new Panel { BackColor = Color.White, Visible = false };
        Controls.Add(surface);
        var header = new Panel { Dock = DockStyle.Top, Height = HeaderHeight, BackColor = Color.FromArgb(234, 245, 245) };
        var title = MakeLabel("基金涨跌", ContentAlignment.MiddleLeft, Ink);
        title.Bounds = new Rectangle(14, 0, 170, HeaderHeight);
        title.Font = new Font(Font.FontFamily, 13, FontStyle.Bold);
        header.Controls.Add(title);
        refresh = MakeButton("刷新数据", "刷新数据", Accent);
        refresh.Bounds = new Rectangle(0, 11, 93, 32);
        refresh.Click += (s, e) => refreshData();
        header.Controls.Add(refresh);
        var openWebsite = MakeButton("打开页面", "打开 QdiiHelp 页面", Color.White);
        openWebsite.ForeColor = Accent;
        openWebsite.FlatAppearance.BorderColor = Color.FromArgb(156, 190, 190);
        openWebsite.FlatAppearance.BorderSize = 1;
        openWebsite.Bounds = new Rectangle(0, 11, 88, 32);
        openWebsite.Click += (s, e) => openPage();
        header.Controls.Add(openWebsite);
        header.Resize += (s, e) =>
        {
            refresh.Left = header.Width - refresh.Width - 12;
            openWebsite.Left = refresh.Left - openWebsite.Width - 8;
        };

        footer = MakeLabel("", ContentAlignment.MiddleLeft, Muted);
        footer.Dock = DockStyle.Bottom;
        footer.Height = FooterHeight;
        footer.Padding = new Padding(12, 0, 8, 0);
        table = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 3, Margin = Padding.Empty };
        table.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 52));
        table.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 24));
        table.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 24));
        surface.Controls.Add(table);
        surface.Controls.Add(footer);
        surface.Controls.Add(header);
        RebuildRows();
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    [StructLayout(LayoutKind.Sequential)]
    struct WindowLimits
    {
        public Point Reserved, MaxSize, MaxPosition, MinTrackSize, MaxTrackSize;
    }

    protected override void WndProc(ref Message message)
    {
        base.WndProc(ref message);
        const int GetMinMaxInfo = 0x0024;
        if (message.Msg == GetMinMaxInfo)
        {
            // The standard Windows minimum width is wider than the collapsed arrow.
            var limits = (WindowLimits)Marshal.PtrToStructure(message.LParam, typeof(WindowLimits));
            limits.MinTrackSize = new Point(ArrowWidth, ArrowHeight);
            Marshal.StructureToPtr(limits, message.LParam, false);
        }
    }

    protected override void OnFormClosing(FormClosingEventArgs args)
    {
        // The tray owns the panel lifetime.
        if (args.CloseReason == CloseReason.UserClosing) args.Cancel = true;
        base.OnFormClosing(args);
    }

    protected override void OnDeactivate(EventArgs args)
    {
        base.OnDeactivate(args);
        if (Expanded && outsideHook == IntPtr.Zero) SetExpanded(false);
    }

    public void SetReady(bool ready)
    {
        if (ready)
        {
            if (!Visible)
            {
                ApplyBounds();
                Show();
            }
        }
        else if (Visible)
        {
            Hide();
            Expanded = false;
            StopOutsideClicks();
            animation.Stop();
            reveal = 0;
            surface.Visible = false;
            UpdateArrow();
        }
    }

    public void SetRefreshState(bool enabled, bool refreshing)
    {
        refresh.Enabled = enabled;
        refresh.Text = refreshing ? "刷新中…" : "刷新数据";
    }

    public void SetMessage(string message)
    {
        footer.Text = message;
        tips.SetToolTip(footer, message);
    }

    public void SetLoading(bool loading)
    {
        if (!hasSnapshot)
            table.GetControlFromPosition(0, 1).Text = loading ? "正在读取基金…" : "暂无基金数据";
    }

    public void SetFunds(FundPanelItem[] next)
    {
        items = next;
        hasSnapshot = true;
        RebuildRows();
    }

    public void UpdatePosition()
    {
        if (Visible) ApplyBounds();
    }

    void SetExpanded(bool expanded)
    {
        Expanded = expanded;
        UpdateArrow();
        surface.Enabled = expanded;
        slideFrom = reveal;
        animationClock.Restart();
        animation.Start();

        if (expanded)
        {
            outsideHook = SetWindowsHookEx(MouseLowLevel, mouseHook, GetModuleHandle(null), 0);
            load();
        }
        else StopOutsideClicks();
    }

    void Animate()
    {
        double target = Expanded ? 1 : 0;
        double duration = Math.Max(70, SlideMilliseconds * Math.Abs(target - slideFrom));
        double progress = Math.Min(1, animationClock.Elapsed.TotalMilliseconds / duration);
        double remaining = 1 - progress;
        reveal = target + (slideFrom - target) * remaining * remaining * remaining;
        if (progress == 1) animation.Stop();
        ApplyBounds();
    }

    delegate IntPtr MouseHook(int code, IntPtr message, IntPtr data);
    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    static extern IntPtr SetWindowsHookEx(int hook, MouseHook callback, IntPtr module, uint threadId);
    [DllImport("user32.dll")]
    static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")]
    static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
    [DllImport("kernel32.dll", CharSet = CharSet.Auto)]
    static extern IntPtr GetModuleHandle(string moduleName);

    IntPtr HandleMouse(int code, IntPtr message, IntPtr data)
    {
        const int LeftDown = 0x0201, RightDown = 0x0204, MiddleDown = 0x0207, XButtonDown = 0x020B;
        long kind = message.ToInt64();
        if (code >= 0 && Expanded && !outsideClickQueued &&
            (kind == LeftDown || kind == RightDown || kind == MiddleDown || kind == XButtonDown))
        {
            // The first two fields are the screen coordinates. Use them only for hit-testing.
            var point = PointToClient(new Point(Marshal.ReadInt32(data), Marshal.ReadInt32(data, 4)));
            bool inside = arrow.Bounds.Contains(point) ||
                (surface.Visible && point.X < arrow.Left && ClientRectangle.Contains(point));
            if (!inside)
            {
                outsideClickQueued = true;
                BeginInvoke((Action)(() =>
                {
                    outsideClickQueued = false;
                    if (Expanded) SetExpanded(false);
                }));
            }
        }
        // Leave the original click available to its destination.
        return CallNextHookEx(IntPtr.Zero, code, message, data);
    }

    void StopOutsideClicks()
    {
        if (outsideHook == IntPtr.Zero) return;
        UnhookWindowsHookEx(outsideHook);
        outsideHook = IntPtr.Zero;
    }

    void UpdateArrow()
    {
        arrow.Text = Expanded ? "›" : "‹";
        arrow.AccessibleName = Expanded ? "收起基金面板" : "展开基金面板";
        tips.SetToolTip(arrow, arrow.AccessibleName);
    }

    void ApplyBounds()
    {
        var work = Screen.PrimaryScreen.WorkingArea;
        int contentWidth = Math.Max(0, Math.Min(476, work.Width) - ArrowWidth);
        int visibleWidth = (int)Math.Round(contentWidth * reveal);
        int width = ArrowWidth + visibleWidth;
        int height = visibleWidth > 0 ? Math.Min(work.Height, HeaderHeight + FooterHeight + 42 * tableRowCount) : ArrowHeight;
        var bounds = new Rectangle(work.Right - width, work.Top + (work.Height - height) / 2, width, height);
        bool resized = Size != bounds.Size;
        if (Bounds != bounds) Bounds = bounds;
        arrow.Bounds = new Rectangle(width - ArrowWidth, (height - ArrowHeight) / 2, ArrowWidth, ArrowHeight);
        if (visibleWidth > 0)
        {
            surface.Bounds = new Rectangle(0, 0, contentWidth, height);
            surface.Visible = true;
            if (resized || Region == null)
            {
                var outline = new Region(new Rectangle(0, 0, visibleWidth, height));
                outline.Union(arrow.Bounds);
                Region = outline;
            }
            float size = Math.Max(1f, Math.Min(9.5f, 0.38f * (height - HeaderHeight - FooterHeight) / tableRowCount));
            if (rowFont == null || Math.Abs(rowFont.Size - size) > 0.01f)
            {
                var previousRow = rowFont;
                var previousReturn = returnFont;
                var previousDetail = detailFont;
                rowFont = new Font(Font.FontFamily, size, FontStyle.Regular);
                returnFont = new Font(Font.FontFamily, size, FontStyle.Bold);
                detailFont = new Font(Font.FontFamily, size * 0.8f, FontStyle.Regular);
                table.Font = rowFont;
                foreach (FundCell cell in table.Controls)
                {
                    cell.DetailFont = detailFont;
                    if (cell.Tag != null) cell.Font = returnFont;
                }
                if (previousRow != null) previousRow.Dispose();
                if (previousReturn != null) previousReturn.Dispose();
                if (previousDetail != null) previousDetail.Dispose();
            }
        }
        else
        {
            surface.Visible = false;
            if (Region != null) Region = null;
        }
    }

    void RebuildRows()
    {
        table.SuspendLayout();
        // Dispose each old label and clear its tooltip before replacing the table contents.
        while (table.Controls.Count != 0)
        {
            var label = table.Controls[0];
            tips.SetToolTip(label, null);
            label.Dispose();
        }
        table.RowStyles.Clear();
        tableRowCount = 1 + Math.Max(1, items.Length);
        table.RowCount = tableRowCount;
        for (int row = 0; row < tableRowCount; row++) table.RowStyles.Add(new RowStyle(SizeType.Percent, 1));
        AddCell(0, 0, "基金", Muted);
        AddCell(1, 0, "预估涨跌", Muted);
        AddCell(2, 0, "正式涨跌", Muted);
        if (items.Length == 0) AddCell(0, 1, hasSnapshot ? "暂无基金" : "正在读取基金…", Muted);
        for (int i = 0; i < items.Length; i++)
        {
            var item = items[i];
            string name = String.IsNullOrWhiteSpace(item.name) ? item.code : item.name;
            AddCell(0, i + 1, name, Ink, name + " · " + item.code + "\n目标净值日 " + item.date,
                name == item.code ? null : item.code);
            string estimateTip = Period(item.estimateFrom, item.estimateTo);
            if (!String.IsNullOrEmpty(item.estimateNote))
                estimateTip = String.IsNullOrEmpty(estimateTip) ? item.estimateNote : estimateTip + "\n" + item.estimateNote;
            AddReturnCell(1, i + 1, item.estimate, item.estimateClosed ? "休市" : "—", estimateTip, item.estimateLabel);
            AddReturnCell(2, i + 1, item.actual, "待公布", Period(item.actualFrom, item.actualTo));
        }
        table.ResumeLayout();
        if (Visible && reveal > 0) ApplyBounds();
    }

    void AddReturnCell(int column, int row, double? value, string missing, string tip, string detail = null)
    {
        Color ink = value > 0 ? GainInk : value < 0 ? LossInk : Muted;
        var cell = AddCell(column, row, Percentage(value, missing), ink, tip, detail);
        if (value.HasValue)
        {
            cell.Tag = true;
            cell.Font = returnFont;
        }
        if (value > 0 || value < 0)
        {
            cell.BackColor = value > 0 ? GainBackground : LossBackground;
            cell.Margin = new Padding(2, 0, 0, 0);
        }
    }

    FundCell AddCell(int column, int row, string text, Color color, string tip = null, string detail = null)
    {
        var cell = new FundCell
        {
            Text = text,
            ForeColor = color,
            TextAlign = column == 0 ? ContentAlignment.MiddleLeft : ContentAlignment.MiddleRight,
            Detail = detail,
            DetailFont = detailFont,
            AccessibleName = detail == null ? text : text + " " + detail,
            AutoEllipsis = true,
            Padding = new Padding(12, 0, 12, 0),
            Margin = Padding.Empty,
        };
        cell.BackColor = row == 0 ? Color.FromArgb(245, 248, 250) : row % 2 == 0 ? Color.FromArgb(249, 251, 252) : Color.White;
        cell.Dock = DockStyle.Fill;
        table.Controls.Add(cell, column, row);
        if (!String.IsNullOrEmpty(tip)) tips.SetToolTip(cell, tip);
        return cell;
    }

    sealed class FundCell : Label
    {
        public string Detail { get; set; }
        public Font DetailFont { get; set; }

        protected override void OnPaint(PaintEventArgs args)
        {
            if (String.IsNullOrEmpty(Detail) || DetailFont == null)
            {
                base.OnPaint(args);
                return;
            }

            int width = Math.Max(0, ClientSize.Width - Padding.Horizontal);
            int split = ClientSize.Height * 55 / 100;
            var main = new Rectangle(Padding.Left, 0, width, split);
            var detail = new Rectangle(Padding.Left, split, width, ClientSize.Height - split);
            var flags = TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis
                | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding;
            flags |= TextAlign == ContentAlignment.MiddleLeft ? TextFormatFlags.Left : TextFormatFlags.Right;
            TextRenderer.DrawText(args.Graphics, Text, Font, main, ForeColor, flags);
            TextRenderer.DrawText(args.Graphics, Detail, DetailFont, detail, Muted, flags);
        }
    }

    static Label MakeLabel(string text, ContentAlignment align, Color color)
    {
        return new Label { Text = text, ForeColor = color, TextAlign = align, AutoEllipsis = true, Margin = Padding.Empty };
    }

    static Button MakeButton(string text, string accessibleName, Color color)
    {
        var button = new Button { Text = text, AccessibleName = accessibleName, BackColor = color, ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
        button.FlatAppearance.BorderSize = 0;
        return button;
    }

    static string Period(string from, string to)
    {
        if (String.IsNullOrEmpty(to)) return null;
        return String.IsNullOrEmpty(from) ? to : from + " 至 " + to;
    }

    static string Percentage(double? value, string missing)
    {
        if (!value.HasValue) return missing;
        string sign = value > 0 ? "+" : value < 0 ? "-" : "";
        return sign + Math.Abs(value.Value * 100).ToString("0.00", CultureInfo.InvariantCulture) + "%";
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            StopOutsideClicks();
            animation.Dispose();
        }
        base.Dispose(disposing);
        if (disposing)
        {
            tips.Dispose();
            if (rowFont != null) rowFont.Dispose();
            if (returnFont != null) returnFont.Dispose();
            if (detailFont != null) detailFont.Dispose();
        }
    }
}

internal sealed class FundPanelSnapshot
{
    public FundPanelItem[] items { get; set; }
}

internal sealed class FundPanelItem
{
    public string code { get; set; }
    public string name { get; set; }
    public string date { get; set; }
    public double? estimate { get; set; }
    public double? actual { get; set; }
    public string estimateLabel { get; set; }
    public string estimateNote { get; set; }
    public string estimateFrom { get; set; }
    public string estimateTo { get; set; }
    public bool estimateClosed { get; set; }
    public string actualFrom { get; set; }
    public string actualTo { get; set; }
}
