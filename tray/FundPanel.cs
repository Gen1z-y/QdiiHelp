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
    const int RowHeight = 48;
    const int SummaryHeight = 24;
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
    readonly Panel scroll;
    IncomeSummary total;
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
    FundPanelItem[] watchItems = new FundPanelItem[0];
    IncomeGroup[] breakdown = new IncomeGroup[0];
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
        var title = MakeLabel("基金收益", ContentAlignment.MiddleLeft, Ink);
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
        scroll = new Panel { Dock = DockStyle.Fill, AutoScroll = true };
        table = new TableLayoutPanel { Dock = DockStyle.Top, ColumnCount = 3, Margin = Padding.Empty };
        foreach (int weight in new[] { 46, 27, 27 })
            table.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, weight));
        scroll.Controls.Add(table);
        surface.Controls.Add(scroll);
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

    public void SetFunds(FundPanelSnapshot next)
    {
        items = next.items;
        watchItems = next.watchItems ?? new FundPanelItem[0];
        total = next.total;
        breakdown = next.breakdown ?? new IncomeGroup[0];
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
        int contentWidth = Math.Max(0, Math.Min(538, work.Width) - ArrowWidth);
        int visibleWidth = (int)Math.Round(contentWidth * reveal);
        int width = ArrowWidth + visibleWidth;
        int height = visibleWidth > 0 ? Math.Min(work.Height, HeaderHeight + FooterHeight + table.Height) : ArrowHeight;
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
            float size = Math.Max(8f, Math.Min(9.5f, contentWidth / 54f));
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
        scroll.SuspendLayout();
        table.SuspendLayout();
        while (table.Controls.Count != 0)
        {
            var label = table.Controls[0];
            tips.SetToolTip(label, null);
            label.Dispose();
        }
        bool showTotal = total != null && items.Length > 0;
        table.RowStyles.Clear();
        int summaryRows = showTotal ? 1 + breakdown.Length : 0;
        bool hasWatch = watchItems.Length > 0;
        bool watchOnly = hasWatch && items.Length == 0;
        int divider = hasWatch && !watchOnly ? 1 + summaryRows + items.Length : -1;
        int fullRows = 1 + Math.Max(1, items.Length + watchItems.Length);
        int compactRows = summaryRows + (divider >= 0 ? 1 : 0);
        table.RowCount = fullRows + compactRows;
        for (int r = 0; r < table.RowCount; r++)
        {
            bool summary = (r > 0 && r <= summaryRows) || r == divider;
            table.RowStyles.Add(new RowStyle(SizeType.Absolute, summary ? SummaryHeight : RowHeight));
        }
        table.Height = RowHeight * fullRows + SummaryHeight * compactRows;
        if (watchOnly) AddWatchHeader(0);
        else
        {
            AddCell(0, 0, "基金  /  净值日", Muted);
            AddCell(1, 0, "预估收益 (元)", Muted);
            AddCell(2, 0, "正式收益 (元)", Muted);
        }
        int row = 1;
        if (showTotal)
        {
            string note = total.date ?? "跨净值日汇总";
            string hint = note + " · 预估计入 " + total.estimate.count + " 只，正式计入 " + total.actual.count + " 只";
            var cells = new[] {
                AddCell(0, row, "最新合计", Accent, hint),
                AddCell(1, row, Money(total.estimate.value), IncomeColor(total.estimate.value), hint),
                AddCell(2, row, Money(total.actual.value), IncomeColor(total.actual.value), hint)
            };
            foreach (var cell in cells)
            {
                cell.BackColor = Color.FromArgb(230, 244, 243);
                cell.Tag = true;
                cell.Font = returnFont;
            }
            row++;
            foreach (var group in breakdown)
            {
                string tip = group.name + " · 预估计入 " + group.estimate.count + " 只，正式计入 " + group.actual.count + " 只";
                if (group.pending > 0) tip += "，待公布 " + group.pending + " 只";
                string actual = !group.actual.value.HasValue && group.pending > 0 ? "待公布" : Money(group.actual.value);
                var groupColor = group.name == "美股" ? ColorTranslator.FromHtml("#587dc6") :
                    group.name == "债基" ? ColorTranslator.FromHtml("#519477") :
                    group.name == "其他" ? ColorTranslator.FromHtml("#865509") : Accent;
                var name = AddCell(0, row, group.name, groupColor, tip);
                name.Padding = new Padding(24, 0, 12, 0);
                var estimateCell = AddCell(1, row, Money(group.estimate.value), IncomeColor(group.estimate.value), tip);
                var actualCell = AddCell(2, row, actual, IncomeColor(group.actual.value), tip);
                name.BackColor = estimateCell.BackColor = actualCell.BackColor = group.name == "美股" ?
                    ColorTranslator.FromHtml("#eef4ff") : group.name == "债基" ?
                    ColorTranslator.FromHtml("#eef8f2") : group.name == "其他" ?
                    ColorTranslator.FromHtml("#fff6e5") : Color.FromArgb(241, 249, 248);
                row++;
            }
        }
        foreach (var item in items) AddFund(item, row++, false);
        if (divider >= 0) AddWatchHeader(row++);
        foreach (var item in watchItems) AddFund(item, row++, true);
        if (row == 1)
        {
            var empty = AddCell(0, 1, hasSnapshot ? "暂无基金" : "正在读取基金…", Muted);
            table.SetColumnSpan(empty, 3);
        }
        table.ResumeLayout();
        scroll.ResumeLayout();
        scroll.AutoScrollPosition = Point.Empty;
        if (Visible && reveal > 0) ApplyBounds();
    }

    void AddWatchHeader(int row)
    {
        string hint = "未持仓基金仅显示涨跌幅，不计入收益合计";
        var cells = new[] {
            AddCell(0, row, "未持仓 · " + watchItems.Length + " 只", Accent, hint),
            AddCell(1, row, "预估涨跌幅", Muted, hint),
            AddCell(2, row, "正式涨跌幅", Muted, hint)
        };
        foreach (var cell in cells) cell.BackColor = Color.FromArgb(238, 244, 248);
        cells[0].Tag = true;
        cells[0].Font = returnFont;
    }

    void AddFund(FundPanelItem item, int row, bool watch)
    {
        string name = String.IsNullOrWhiteSpace(item.name) ? item.code : item.name;
        string date = item.date == null ? "" : item.date;
        string note = watch ? "未持仓，仅显示涨跌幅，不计入收益合计" : item.incomeNote;
        string why = note == "未录入" ? "请在网页的「持仓收益」中录入金额和收益。" :
            note == "录入前" ? "该区间早于当前持仓基准，不倒推收益。" :
            note == "需校准" ? "净值修订、分红或折算，请校准持仓。" : note;
        var nameCell = AddCell(0, row, name, Ink, name + " · " + item.code + "\n净值日 " + date + "\n" + why,
            item.code + "  ·  " + date);
        // Match the card background and accent in public/style.css.
        if (item.fundType == "index")
        {
            nameCell.BackColor = ColorTranslator.FromHtml("#eef4ff");
            nameCell.TypeAccent = ColorTranslator.FromHtml("#587dc6");
        }
        else if (item.fundType == "bond")
        {
            nameCell.BackColor = ColorTranslator.FromHtml("#eef8f2");
            nameCell.TypeAccent = ColorTranslator.FromHtml("#519477");
        }
        else if (item.fundType == "other")
        {
            nameCell.BackColor = ColorTranslator.FromHtml("#fff6e5");
            nameCell.TypeAccent = ColorTranslator.FromHtml("#bf811e");
        }
        else if (item.fundType == "stock")
        {
            nameCell.BackColor = Color.White;
            nameCell.TypeAccent = ColorTranslator.FromHtml("#b4a3ce");
        }
        string estimateTip = Period(item.estimateFrom, item.estimateTo);
        if (!String.IsNullOrEmpty(item.estimateNote))
            estimateTip = String.IsNullOrEmpty(estimateTip) ? item.estimateNote : estimateTip + "\n" + item.estimateNote;
        if (watch)
        {
            string label = item.estimateLabel ?? "";
            AddIncome(1, row, null, item.estimate, item.estimateClosed ? "休市" : "—", estimateTip, label);
            AddIncome(2, row, null, item.actual, item.actualTo == null ? "待公布" : "—",
                Period(item.actualFrom, item.actualTo), "");
            return;
        }
        AddIncome(1, row, item.estimateIncome, item.estimate, item.estimateClosed ? "休市" : "—", estimateTip, note);
        AddIncome(2, row, item.actualIncome, item.actual, item.actualTo == null ? "待公布" : "—",
            Period(item.actualFrom, item.actualTo), note);
    }

    static Color IncomeColor(double? value)
    {
        return value > 0 ? GainInk : value < 0 ? LossInk : Muted;
    }

    static string Money(double? value)
    {
        if (!value.HasValue) return "—";
        return value.Value.ToString("+#,##0.00;-#,##0.00;0.00", CultureInfo.InvariantCulture);
    }

    void AddIncome(int column, int row, double? amount, double? rate, string missing, string tip, string note)
    {
        double? value = amount ?? rate;
        string main = amount.HasValue ? Money(amount) : Percentage(rate, missing);
        string detail = amount.HasValue ? Percentage(rate, null) : rate.HasValue ? note ?? "仅供参考" : null;
        var cell = AddCell(column, row, main, IncomeColor(value), tip, detail);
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
        public Color TypeAccent { get; set; }

        protected override void OnPaint(PaintEventArgs args)
        {
            if (String.IsNullOrEmpty(Detail) || DetailFont == null)
            {
                base.OnPaint(args);
                return;
            }

            if (!TypeAccent.IsEmpty)
            {
                using (var brush = new SolidBrush(TypeAccent))
                    args.Graphics.FillRectangle(brush, 0, 0, 4, ClientSize.Height);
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
    public FundPanelItem[] watchItems { get; set; }
    public IncomeSummary total { get; set; }
    public IncomeGroup[] breakdown { get; set; }
}

internal sealed class IncomeTotal
{
    public double? value { get; set; }
    public int count { get; set; }
}

internal sealed class IncomeSummary : IncomeAmounts
{
    public string date { get; set; }
}

internal sealed class IncomeGroup : IncomeAmounts
{
    public string name { get; set; }
    public int pending { get; set; }
}

internal class IncomeAmounts
{
    public IncomeTotal estimate { get; set; }
    public IncomeTotal actual { get; set; }
}

internal sealed class FundPanelItem
{
    public string fundType { get; set; }
    public string code { get; set; }
    public string name { get; set; }
    public string date { get; set; }
    public double? estimateIncome { get; set; }
    public double? actualIncome { get; set; }
    public string incomeNote { get; set; }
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
