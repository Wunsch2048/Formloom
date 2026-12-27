using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace Formloom.Portable
{
    internal interface IBackdropHost
    {
        void PaintBackdrop(Control child, PaintEventArgs e);
    }

    internal static class UiDraw
    {
        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);
        [DllImport("user32.dll")]
        static extern bool ReleaseCapture();
        [DllImport("user32.dll")]
        static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        internal static void BeginWindowDrag(Form form)
        {
            if (form == null || !form.IsHandleCreated) return;
            ReleaseCapture();
            SendMessage(form.Handle, 0x00A1, (IntPtr)2, IntPtr.Zero);
        }

        internal static void ApplyFramelessStyle(IntPtr hwnd, bool dark)
        {
            ApplyDarkTitleBar(hwnd, dark);
            // Windows 11 native rounded corners (DWMWA_WINDOW_CORNER_PREFERENCE = 33, DWMWCP_ROUND = 2)
            int corner = 2;
            try { DwmSetWindowAttribute(hwnd, 33, ref corner, sizeof(int)); } catch { }
        }

        internal static void ApplyDarkTitleBar(IntPtr hwnd, bool dark)
        {
            if (!dark) return;
            int val = 1;
            try { DwmSetWindowAttribute(hwnd, 20, ref val, sizeof(int)); } catch { }
        }

        internal static GraphicsPath RoundRect(RectangleF r, float radius)
        {
            float d = Math.Min(radius * 2f, Math.Min(r.Width, r.Height));
            var p = new GraphicsPath();
            if (d <= 0.5f) { p.AddRectangle(r); return p; }
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        internal static GraphicsPath Pill(RectangleF r)
        {
            return RoundRect(r, r.Height / 2f);
        }

        internal static void PaintPage(Control control, PaintEventArgs e)
        {
            for (Control p = control.Parent; p != null; p = p.Parent)
            {
                var card = p as RoundedCard;
                if (card != null && card.FillColor.A == 255)
                {
                    e.Graphics.Clear(card.FillColor);
                    return;
                }
                var solid = p as SolidSurfacePanel;
                if (solid != null)
                {
                    e.Graphics.Clear(solid.SurfaceColor);
                    return;
                }
            }
            var host = control.FindForm() as IBackdropHost;
            if (host == null) e.Graphics.Clear(control.BackColor);
            else host.PaintBackdrop(control, e);
        }

        static Dictionary<string, object> ReadHostSettings()
        {
            try
            {
                string data = Program.DataRoot();
                if (Path.IsPathRooted(data))
                {
                    var path = Path.Combine(data, "desktop-host.settings.json");
                    if (File.Exists(path))
                    {
                        return new JavaScriptSerializer().DeserializeObject(File.ReadAllText(path))
                            as Dictionary<string, object>;
                    }
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
            return null;
        }

        internal static bool IsDark()
        {
            var settings = ReadHostSettings();
            if (settings != null)
            {
                object theme;
                if (settings.TryGetValue("theme", out theme))
                {
                    if (Object.Equals(theme, "dark")) return true;
                    if (Object.Equals(theme, "light")) return false;
                }
            }
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
                    return key != null && Object.Equals(key.GetValue("AppsUseLightTheme"), 0);
            }
            catch (System.Security.SecurityException) { return true; }
            catch (UnauthorizedAccessException) { return true; }
        }

        static Color ParseHexColor(string raw, Color fallback)
        {
            if (String.IsNullOrWhiteSpace(raw)) return fallback;
            string s = raw.Trim();
            if (s.StartsWith("#")) s = s.Substring(1);
            if (s.Length == 6)
            {
                int val;
                if (Int32.TryParse(s, System.Globalization.NumberStyles.HexNumber, null, out val))
                    return Color.FromArgb((val >> 16) & 255, (val >> 8) & 255, val & 255);
            }
            return fallback;
        }

        internal static Color AccentColor(bool dark)
        {
            Color defaultAccent = dark ? Color.FromArgb(255, 68, 58) : Color.FromArgb(232, 53, 46);
            var settings = ReadHostSettings();
            if (settings == null) return defaultAccent;
            object rawKey;
            if (!settings.TryGetValue("accentColor", out rawKey) || rawKey == null) return defaultAccent;
            string key = rawKey.ToString().Trim().ToLowerInvariant();
            if (key == "custom")
            {
                object customHex;
                if (settings.TryGetValue("customAccent", out customHex) && customHex != null)
                    return ParseHexColor(customHex.ToString(), defaultAccent);
                return defaultAccent;
            }
            switch (key)
            {
                case "amber": return dark ? Color.FromArgb(245, 166, 35) : Color.FromArgb(217, 132, 16);
                case "emerald": return dark ? Color.FromArgb(46, 212, 138) : Color.FromArgb(22, 163, 98);
                case "cyan": return dark ? Color.FromArgb(45, 206, 224) : Color.FromArgb(14, 152, 174);
                case "blue": return dark ? Color.FromArgb(78, 152, 255) : Color.FromArgb(45, 114, 232);
                case "violet": return dark ? Color.FromArgb(168, 122, 255) : Color.FromArgb(128, 82, 226);
                default: return defaultAccent;
            }
        }

        internal static Size UnifiedClientSize()
        {
            var area = Screen.PrimaryScreen != null ? Screen.PrimaryScreen.WorkingArea : new Rectangle(0, 0, 1440, 900);
            int maxW = Math.Max(780, area.Width - 64);
            int maxH = Math.Max(560, area.Height - 64);
            int w = Math.Min(980, maxW);
            int h = Math.Min(680, maxH);
            return new Size(w, h);
        }

        internal static Size CompactDialogSize(int targetW, int targetH)
        {
            var area = Screen.PrimaryScreen != null ? Screen.PrimaryScreen.WorkingArea : new Rectangle(0, 0, 1440, 900);
            int w = Math.Min(targetW, Math.Max(520, area.Width - 64));
            int h = Math.Min(targetH, Math.Max(280, area.Height - 64));
            return new Size(w, h);
        }

        internal static Control CreateTitleBar(Form form, bool dark, bool showSteps = false, string subtitle = "FORMLOOM · 织形")
        {
            Color accent = AccentColor(dark);
            var bar = new PageLayout
            {
                Dock = DockStyle.Top,
                Height = 48,
                ColumnCount = 3,
                RowCount = 1,
                Margin = Padding.Empty,
                Padding = new Padding(20, 6, 12, 0)
            };
            bar.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 240));
            bar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            bar.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 76));
            bar.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

            var brandMark = new BrandStrip(dark, accent, subtitle);
            brandMark.Dock = DockStyle.Fill;
            brandMark.MouseDown += (s, e) => { if (e.Button == MouseButtons.Left) BeginWindowDrag(form); };

            var drag = new PageLabel { Dock = DockStyle.Fill, Margin = Padding.Empty };
            drag.MouseDown += (s, e) => { if (e.Button == MouseButtons.Left) BeginWindowDrag(form); };
            bar.MouseDown += (s, e) => { if (e.Button == MouseButtons.Left) BeginWindowDrag(form); };

            var winBtns = new PageLayout { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 1, Margin = Padding.Empty };
            winBtns.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            winBtns.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            winBtns.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

            var minBtn = new ChromeButton(dark, false, accent);
            minBtn.Dock = DockStyle.Fill;
            minBtn.Click += (s, e) => { form.WindowState = FormWindowState.Minimized; };

            var closeBtn = new ChromeButton(dark, true, accent);
            closeBtn.Dock = DockStyle.Fill;
            closeBtn.Click += (s, e) => { form.Close(); };

            winBtns.Controls.Add(minBtn, 0, 0);
            winBtns.Controls.Add(closeBtn, 1, 0);

            bar.Controls.Add(brandMark, 0, 0);
            bar.Controls.Add(drag, 1, 0);
            bar.Controls.Add(winBtns, 2, 0);
            return bar;
        }

        internal static void PaintHostBackdrop(Form form, Control child, PaintEventArgs e, ref Bitmap cache, bool dark)
        {
            var size = form.ClientSize;
            if (size.Width < 1 || size.Height < 1) return;
            if (cache == null || cache.Size != size)
            {
                if (cache != null) cache.Dispose();
                cache = new Bitmap(size.Width, size.Height);
                using (var g = Graphics.FromImage(cache)) DrawBackdrop(g, size, dark, AccentColor(dark));
            }
            Point origin = Point.Empty;
            for (Control c = child; c != null && c != form; c = c.Parent)
                origin.Offset(c.Location);
            var clip = e.ClipRectangle;
            e.Graphics.DrawImage(cache, clip, new Rectangle(clip.X + origin.X, clip.Y + origin.Y,
                clip.Width, clip.Height), GraphicsUnit.Pixel);
        }

        static float Clamp01(float v) { return v < 0f ? 0f : (v > 1f ? 1f : v); }
        static float Smoothstep(float e0, float e1, float x)
        {
            float t = Clamp01((x - e0) / (e1 - e0));
            return t * t * (3f - 2f * t);
        }

        internal static void DrawBackdrop(Graphics g, Size size, bool dark)
        {
            DrawBackdrop(g, size, dark, AccentColor(dark));
        }

        // Obsidian Prism procedural surface: flowing diagonal silk aurora + subtle monospace micro-dot/digit glint
        internal static void DrawBackdrop(Graphics g, Size size, bool dark, Color accent)
        {
            int w = size.Width, h = size.Height;
            if (w < 1 || h < 1) return;
            float ar = accent.R / 255f, ag = accent.G / 255f, ab = accent.B / 255f;

            using (var pxBmp = new Bitmap(w, h, PixelFormat.Format24bppRgb))
            {
                var rect = new Rectangle(0, 0, w, h);
                var data = pxBmp.LockBits(rect, ImageLockMode.WriteOnly, PixelFormat.Format24bppRgb);
                try
                {
                    int stride = data.Stride;
                    byte[] buf = new byte[stride * h];
                    float invW = 1f / Math.Max(1, w - 1);
                    float invH = 1f / Math.Max(1, h - 1);
                    float aspect = (float)w / Math.Max(1, h);

                    for (int y = 0; y < h; y++)
                    {
                        float v = y * invH;
                        int rowOff = y * stride;
                        bool dotRow = (y % 24) == 12;
                        for (int x = 0; x < w; x++)
                        {
                            float u = x * invW;
                            float r, gr, b;

                            // Flowing diagonal silk coordinates (zero concentric rings)
                            float sx = u * aspect;
                            float d1 = sx * 0.78f + v * 0.62f;
                            float d2 = sx * 0.52f - v * 0.85f;
                            float flow = 0.24f * (float)Math.Sin(d2 * 3.1f + 0.6f)
                                       + 0.14f * (float)Math.Cos(d1 * 2.4f - d2 * 1.8f);
                            float fold1 = 0.5f + 0.5f * (float)Math.Sin((d1 + flow) * 4.4f);
                            float fold2 = 0.5f + 0.5f * (float)Math.Sin((d1 * 1.65f - flow * 0.9f) * 3.2f + 1.4f);
                            float silk = (fold1 * fold1 * 0.68f + fold2 * fold2 * 0.32f);

                            // Diagonal prism ridge: narrow specular band sweeping across the left-to-top-right diagonal
                            float prismDist = (u * 0.88f + v * 0.52f) - 0.68f + 0.08f * (float)Math.Sin(v * 5.2f + u * 2.1f);
                            float prism = (float)Math.Exp(-(prismDist * prismDist) * 26.0f);
                            float secondaryRidge = (float)Math.Exp(-((prismDist + 0.34f) * (prismDist + 0.34f)) * 42.0f);

                            // Soft corner ambient wash (upper-left to lower-center diagonal)
                            float auroraMask = Smoothstep(0.0f, 0.85f, 1.0f - Math.Abs(u * 0.7f - v * 0.55f - 0.02f));
                            float edgeVignette = 1.0f - 0.22f * ((u - 0.5f) * (u - 0.5f) + (v - 0.5f) * (v - 0.5f));

                            if (dark)
                            {
                                // Deep obsidian #0A0B0F + diagonal silk aurora + prism specular facet
                                float baseR = 0.039f, baseG = 0.042f, baseB = 0.054f;
                                float aurora = (silk * 0.095f + prism * 0.115f + secondaryRidge * 0.048f) * auroraMask;
                                float coolSpec = prism * 0.045f * (1.0f - u * 0.4f);

                                r = (baseR + aurora * (0.24f + 0.76f * ar) + coolSpec * 0.72f) * edgeVignette;
                                gr = (baseG + aurora * (0.26f + 0.74f * ag) + coolSpec * 0.82f) * edgeVignette;
                                b = (baseB + aurora * (0.34f + 0.66f * ab) + coolSpec * 1.00f) * edgeVignette;

                                if (dotRow && (x % 24) == 12)
                                {
                                    float glint = 0.026f + prism * 0.055f + secondaryRidge * 0.025f;
                                    r += glint * (0.70f + 0.30f * ar);
                                    gr += glint * (0.74f + 0.26f * ag);
                                    b += glint * (0.86f + 0.14f * ab);
                                }
                                r = Clamp01(r); gr = Clamp01(gr); b = Clamp01(b);
                            }
                            else
                            {
                                // Alabaster prism paper #F4F5F8 + diagonal translucent aurora sheen
                                float tint = (silk * 0.036f + prism * 0.052f + secondaryRidge * 0.024f) * auroraMask;
                                r = Clamp01(0.958f - tint * (1.0f - ar * 0.88f) + prism * 0.014f);
                                gr = Clamp01(0.962f - tint * (1.0f - ag * 0.88f) + prism * 0.014f);
                                b = Clamp01(0.972f - tint * (1.0f - ab * 0.88f) + prism * 0.018f);

                                if (dotRow && (x % 24) == 12)
                                {
                                    float glint = 0.028f + prism * 0.045f;
                                    r = Clamp01(r - glint * (1.0f - ar * 0.45f));
                                    gr = Clamp01(gr - glint * (1.0f - ag * 0.45f));
                                    b = Clamp01(b - glint * (1.0f - ab * 0.45f));
                                }
                            }
                            int idx = rowOff + x * 3;
                            buf[idx] = (byte)(b * 255f);
                            buf[idx + 1] = (byte)(gr * 255f);
                            buf[idx + 2] = (byte)(r * 255f);
                        }
                    }
                    Marshal.Copy(buf, 0, data.Scan0, buf.Length);
                }
                finally { pxBmp.UnlockBits(data); }
                g.DrawImageUnscaled(pxBmp, 0, 0);
            }

            // Ultra-subtle diagonal prism hairline & monospace micro-digit telemetry glint
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
            Color prismLine = dark ? Color.FromArgb(24, accent) : Color.FromArgb(22, accent);
            using (var pPen = new Pen(prismLine, 1f))
                g.DrawLine(pPen, 0f, h * 0.72f, w * 0.56f, 0f);

            Color digitCol = dark ? Color.FromArgb(24, 224, 232, 248) : Color.FromArgb(26, 22, 28, 42);
            using (var monoFont = new Font("Consolas", 7.2f, FontStyle.Regular))
            using (var digitBrush = new SolidBrush(digitCol))
            {
                string[] glyphs = { "01", "22", "A4", "F0" };
                int stepY = Math.Max(96, h / 5);
                for (int i = 0; i < glyphs.Length; i++)
                {
                    int gy = 78 + i * stepY;
                    if (gy + 16 < h - 36)
                        g.DrawString(glyphs[i], monoFont, digitBrush, 10f, gy);
                }
            }

            Color rim = dark ? Color.FromArgb(44, 255, 255, 255) : Color.FromArgb(32, 17, 19, 24);
            using (var pen = new Pen(rim, 1f))
                g.DrawRectangle(pen, 0.5f, 0.5f, w - 1f, h - 1f);
        }
    }

    internal sealed class SolidSurfacePanel : Panel
    {
        readonly Color surfaceColor;
        readonly Color leftDivider;
        internal Color SurfaceColor { get { return surfaceColor; } }

        internal SolidSurfacePanel(Color surface, Color divider)
        {
            surfaceColor = surface;
            leftDivider = divider;
            BackColor = surface;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.Clear(surfaceColor);
            if (leftDivider.A > 0)
            {
                using (var pen = new Pen(leftDivider, 1f))
                    e.Graphics.DrawLine(pen, 0.5f, 0f, 0.5f, Height);
            }
        }
    }

    internal sealed class BrandStrip : Control
    {
        readonly bool dark;
        readonly Color accent;
        readonly string caption;
        readonly Font brandFont;

        internal BrandStrip(bool dark, Color accent, string caption)
        {
            this.dark = dark;
            this.accent = accent;
            this.caption = caption;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            brandFont = new Font("Segoe UI Variable Small", 8.5F, FontStyle.Bold);
            Font = brandFont;
            Width = 220;
        }

        protected override void OnPaintBackground(PaintEventArgs e) { UiDraw.PaintPage(this, e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
            float s = g.DpiY / 96f;
            float cy = Height / 2f;
            using (var halo = new SolidBrush(Color.FromArgb(52, accent)))
                g.FillEllipse(halo, 0f, cy - 5.5f * s, 11f * s, 11f * s);
            using (var dot = new SolidBrush(accent))
                g.FillEllipse(dot, 2f * s, cy - 3.5f * s, 7f * s, 7f * s);
            Color fg = dark ? Color.FromArgb(228, 244, 245, 248) : Color.FromArgb(220, 17, 19, 24);
            int textX = (int)Math.Round(18f * s);
            TextRenderer.DrawText(g, caption, Font, new Rectangle(textX, 0, Math.Max(1, Width - textX), Height), fg,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) brandFont.Dispose();
            base.Dispose(disposing);
        }
    }

    internal sealed class ChromeButton : Control
    {
        bool hovered, pressed;
        readonly bool dark, isClose;
        readonly Color accent;

        internal ChromeButton(bool dark, bool isClose, Color accent)
        {
            this.dark = dark;
            this.isClose = isClose;
            this.accent = accent;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            Cursor = Cursors.Hand;
        }

        protected override void OnPaintBackground(PaintEventArgs e) { UiDraw.PaintPage(this, e); }
        protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); hovered = true; Invalidate(); }
        protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); hovered = false; pressed = false; Invalidate(); }
        protected override void OnMouseDown(MouseEventArgs e) { base.OnMouseDown(e); if (e.Button == MouseButtons.Left) { pressed = true; Invalidate(); } }
        protected override void OnMouseUp(MouseEventArgs e) { base.OnMouseUp(e); pressed = false; Invalidate(); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var rect = new RectangleF(3f, 4f, Width - 6f, Height - 8f);
            if (hovered)
            {
                Color bg = isClose
                    ? Color.FromArgb(pressed ? 220 : 190, accent)
                    : (dark ? Color.FromArgb(pressed ? 44 : 28, 255, 255, 255) : Color.FromArgb(pressed ? 30 : 18, 17, 19, 23));
                using (var path = UiDraw.RoundRect(rect, 8f))
                using (var br = new SolidBrush(bg))
                    g.FillPath(br, path);
            }
            Color fg = (hovered && isClose)
                ? Color.White
                : (dark ? Color.FromArgb(hovered ? 245 : 165, 243, 244, 246) : Color.FromArgb(hovered ? 235 : 155, 17, 19, 23));
            float cx = Width / 2f, cy = Height / 2f;
            using (var pen = new Pen(fg, 1.35f) { StartCap = LineCap.Round, EndCap = LineCap.Round })
            {
                if (isClose)
                {
                    g.DrawLine(pen, cx - 4f, cy - 4f, cx + 4f, cy + 4f);
                    g.DrawLine(pen, cx + 4f, cy - 4f, cx - 4f, cy + 4f);
                }
                else
                {
                    g.DrawLine(pen, cx - 4.5f, cy, cx + 4.5f, cy);
                }
            }
        }
    }

    internal sealed class PageLayout : TableLayoutPanel
    {
        internal PageLayout() { DoubleBuffered = true; }
        protected override void OnPaintBackground(PaintEventArgs e) { UiDraw.PaintPage(this, e); }
    }

    internal sealed class PageActions : FlowLayoutPanel
    {
        internal PageActions() { DoubleBuffered = true; }
        protected override void OnPaintBackground(PaintEventArgs e) { UiDraw.PaintPage(this, e); }
    }

    internal sealed class PageLabel : Label
    {
        protected override void OnPaintBackground(PaintEventArgs e) { UiDraw.PaintPage(this, e); }
    }

    internal sealed class RoundedCard : Panel
    {
        readonly Color fill, stroke;
        readonly float radius;

        internal Color FillColor { get { return fill; } }

        internal RoundedCard(Color fill, Color stroke, float radius = 14f)
        {
            this.fill = fill;
            this.stroke = stroke;
            this.radius = radius;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        }

        protected override void OnPaintBackground(PaintEventArgs e) { UiDraw.PaintPage(this, e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var rect = new RectangleF(0.75f, 0.75f, Width - 1.5f, Height - 1.5f);
            using (var path = UiDraw.RoundRect(rect, radius))
            using (var br = new SolidBrush(fill))
            using (var pen = new Pen(stroke, 1f))
            {
                g.FillPath(br, path);
                g.DrawPath(pen, path);
            }
        }
    }

    internal abstract class ActionButton : Control
    {
        protected override bool IsInputKey(Keys keys)
        {
            return keys == Keys.Space || keys == Keys.Enter || base.IsInputKey(keys);
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (e.KeyData == Keys.Space || e.KeyData == Keys.Enter) e.Handled = true;
            base.OnKeyDown(e);
        }

        protected override void OnKeyUp(KeyEventArgs e)
        {
            if (Enabled && Focused && (e.KeyData == Keys.Space || e.KeyData == Keys.Enter))
            {
                e.Handled = true;
                OnClick(EventArgs.Empty);
            }
            base.OnKeyUp(e);
        }

        protected override void OnGotFocus(EventArgs e) { base.OnGotFocus(e); Invalidate(); }
        protected override void OnLostFocus(EventArgs e) { base.OnLostFocus(e); Invalidate(); }

        protected void PaintFocus(Graphics graphics, Color color)
        {
            if (Focused && ShowFocusCues)
                ControlPaint.DrawFocusRectangle(graphics, Rectangle.Inflate(ClientRectangle, -10, -5), color, BackColor);
        }
    }

    internal sealed class PillButton : ActionButton
    {
        bool hovered, pressed, selected;
        readonly bool primaryStyle;
        readonly Color fill, fillHover, fillSelected, stroke, strokeHover, strokeSelected, ink, inkSelected;

        internal bool Selected
        {
            get { return selected; }
            set { if (selected != value) { selected = value; Invalidate(); } }
        }

        internal PillButton(bool dark, string text, bool isPrimary = false)
        {
            Text = text;
            primaryStyle = isPrimary;
            Color accent = UiDraw.AccentColor(dark);
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw |
                ControlStyles.Selectable, true);
            Cursor = Cursors.Hand;
            if (isPrimary)
            {
                fill = dark ? Color.FromArgb(245, 246, 248) : Color.FromArgb(17, 19, 24);
                fillHover = dark ? Color.White : Color.FromArgb(36, 40, 50);
                fillSelected = fillHover;
                stroke = fill;
                strokeHover = fillHover;
                strokeSelected = fillHover;
                ink = dark ? Color.FromArgb(12, 13, 16) : Color.FromArgb(248, 249, 251);
                inkSelected = ink;
            }
            else
            {
                fill = dark ? Color.FromArgb(24, 26, 32) : Color.FromArgb(246, 247, 250);
                fillHover = dark ? Color.FromArgb(34, 37, 45) : Color.FromArgb(236, 239, 245);
                fillSelected = dark ? Color.FromArgb(46, 22, 24) : Color.FromArgb(255, 242, 242);
                stroke = dark ? Color.FromArgb(46, 255, 255, 255) : Color.FromArgb(34, 17, 19, 24);
                strokeHover = dark ? Color.FromArgb(82, 255, 255, 255) : Color.FromArgb(66, 17, 19, 24);
                strokeSelected = accent;
                ink = dark ? Color.FromArgb(234, 236, 242) : Color.FromArgb(24, 27, 34);
                inkSelected = ink;
            }
        }

        protected override void OnPaintBackground(PaintEventArgs e) { UiDraw.PaintPage(this, e); }
        protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); hovered = true; Invalidate(); }
        protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); hovered = false; pressed = false; Invalidate(); }
        protected override void OnMouseDown(MouseEventArgs e) { base.OnMouseDown(e); if (e.Button == MouseButtons.Left) { pressed = true; Invalidate(); } }
        protected override void OnMouseUp(MouseEventArgs e) { base.OnMouseUp(e); pressed = false; Invalidate(); }
        protected override void OnTextChanged(EventArgs e) { base.OnTextChanged(e); Invalidate(); }
        protected override void OnEnabledChanged(EventArgs e) { base.OnEnabledChanged(e); Cursor = Enabled ? Cursors.Hand : Cursors.Default; Invalidate(); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

            var rect = new RectangleF(1f, 1f, Width - 2f, Height - 2f);
            if (pressed && Enabled) rect.Inflate(-0.6f, -0.6f);
            Color bg = selected ? fillSelected : (hovered && Enabled ? fillHover : fill);
            Color bd = selected ? strokeSelected : (hovered && Enabled ? strokeHover : stroke);
            Color fg = selected ? inkSelected : ink;
            if (!Enabled)
            {
                bg = primaryStyle ? Color.FromArgb(72, bg) : Color.FromArgb(135, bg);
                bd = Color.FromArgb(70, bd);
                fg = Color.FromArgb(115, fg);
            }

            using (var path = UiDraw.Pill(rect))
            using (var br = new SolidBrush(bg))
            using (var pen = new Pen(bd, selected ? 1.4f : 1f))
            {
                g.FillPath(br, path);
                g.DrawPath(pen, path);
            }
            TextRenderer.DrawText(g, Text, Font, ClientRectangle, fg,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
            PaintFocus(g, fg);
        }
    }

    // Modern selectable card for Engine & Install Mode choices (title + subtitle + optional badge + radio dot)
    internal sealed class SelectableCard : ActionButton
    {
        bool hovered, pressed, selected;
        string titleText, subtitleText, badgeText;
        readonly bool dark;
        readonly Color accent;
        readonly Font titleFont, subFont, badgeFont;

        internal bool Selected
        {
            get { return selected; }
            set { if (selected != value) { selected = value; Invalidate(); } }
        }

        internal string TitleText
        {
            get { return titleText; }
            set { titleText = value ?? ""; Text = titleText; Invalidate(); }
        }

        internal string SubtitleText
        {
            get { return subtitleText; }
            set { subtitleText = value ?? ""; Invalidate(); }
        }

        internal string BadgeText
        {
            get { return badgeText; }
            set { badgeText = value ?? ""; Invalidate(); }
        }

        internal SelectableCard(bool dark, Color accent, string title, string subtitle, string badge = "")
        {
            this.dark = dark;
            this.accent = accent;
            titleText = title ?? "";
            subtitleText = subtitle ?? "";
            badgeText = badge ?? "";
            Text = titleText;
            titleFont = new Font("Microsoft YaHei UI", 9.2F, FontStyle.Bold);
            subFont = new Font("Microsoft YaHei UI", 8.0F, FontStyle.Regular);
            badgeFont = new Font("Microsoft YaHei UI", 7.5F, FontStyle.Bold);
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw |
                ControlStyles.Selectable, true);
            Cursor = Cursors.Hand;
        }

        protected override void OnPaintBackground(PaintEventArgs e) { UiDraw.PaintPage(this, e); }
        protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); hovered = true; Invalidate(); }
        protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); hovered = false; pressed = false; Invalidate(); }
        protected override void OnMouseDown(MouseEventArgs e) { base.OnMouseDown(e); if (e.Button == MouseButtons.Left) { pressed = true; Invalidate(); } }
        protected override void OnMouseUp(MouseEventArgs e) { base.OnMouseUp(e); pressed = false; Invalidate(); }
        protected override void OnEnabledChanged(EventArgs e) { base.OnEnabledChanged(e); Cursor = Enabled ? Cursors.Hand : Cursors.Default; Invalidate(); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
            float s = g.DpiY / 96f;

            var rect = new RectangleF(1f, 1f, Width - 2f, Height - 2f);
            if (pressed && Enabled) rect.Inflate(-0.5f * s, -0.5f * s);

            Color bg;
            Color bd;
            if (selected)
            {
                bg = dark
                    ? Color.FromArgb(255, Math.Min(255, 22 + accent.R / 10), Math.Min(255, 23 + accent.G / 10), Math.Min(255, 28 + accent.B / 10))
                    : Color.FromArgb(255, Math.Max(238, 255 - (255 - accent.R) / 14), Math.Max(238, 255 - (255 - accent.G) / 14), Math.Max(238, 255 - (255 - accent.B) / 14));
                bd = Enabled ? accent : Color.FromArgb(130, accent);
            }
            else if (hovered && Enabled)
            {
                bg = dark ? Color.FromArgb(30, 32, 40) : Color.FromArgb(245, 247, 251);
                bd = dark ? Color.FromArgb(72, 255, 255, 255) : Color.FromArgb(62, 17, 19, 24);
            }
            else
            {
                bg = dark ? Color.FromArgb(20, 21, 27) : Color.FromArgb(250, 251, 253);
                bd = dark ? Color.FromArgb(34, 255, 255, 255) : Color.FromArgb(28, 17, 19, 24);
            }

            using (var path = UiDraw.RoundRect(rect, 12f * s))
            using (var br = new SolidBrush(Enabled ? bg : Color.FromArgb(150, bg)))
            using (var pen = new Pen(bd, (selected ? 1.5f : 1f) * s))
            {
                g.FillPath(br, path);
                g.DrawPath(pen, path);
            }

            // Radio circle on left
            float radioX = 13f * s;
            float radioY = 14f * s;
            float radioD = 14f * s;
            if (selected)
            {
                using (var br = new SolidBrush(Enabled ? accent : Color.FromArgb(130, accent)))
                    g.FillEllipse(br, radioX, radioY, radioD, radioD);
                using (var inner = new SolidBrush(Color.White))
                    g.FillEllipse(inner, radioX + 4.3f * s, radioY + 4.3f * s, 5.4f * s, 5.4f * s);
            }
            else
            {
                Color ring = dark ? Color.FromArgb(88, 255, 255, 255) : Color.FromArgb(86, 17, 19, 24);
                using (var pen = new Pen(ring, 1.3f * s))
                    g.DrawEllipse(pen, radioX + 0.6f * s, radioY + 0.6f * s, radioD - 1.2f * s, radioD - 1.2f * s);
            }

            // Optional top-right badge pill
            int badgeReserved = (int)Math.Round(12f * s);
            if (!String.IsNullOrEmpty(badgeText))
            {
                var bs = TextRenderer.MeasureText(g, badgeText, badgeFont, Size, TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);
                int bw = bs.Width + (int)Math.Round(12f * s);
                int bh = (int)Math.Round(18f * s);
                var bRect = new RectangleF(Width - bw - 10f * s, 11f * s, bw, bh);
                Color bBg = selected
                    ? Color.FromArgb(dark ? 54 : 30, accent)
                    : (dark ? Color.FromArgb(24, 255, 255, 255) : Color.FromArgb(16, 17, 19, 24));
                Color bFg = selected
                    ? (dark ? Color.FromArgb(255, Math.Min(255, accent.R + 40), Math.Min(255, accent.G + 40), Math.Min(255, accent.B + 40)) : accent)
                    : (dark ? Color.FromArgb(168, 176, 188) : Color.FromArgb(92, 100, 114));
                using (var bp = UiDraw.Pill(bRect))
                using (var bb = new SolidBrush(bBg))
                    g.FillPath(bb, bp);
                TextRenderer.DrawText(g, badgeText, badgeFont, Rectangle.Round(bRect), bFg,
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);
                badgeReserved = bw + (int)Math.Round(18f * s);
            }

            Color fgTitle = dark ? Color.FromArgb(244, 245, 248) : Color.FromArgb(17, 19, 24);
            Color fgSub = dark ? Color.FromArgb(148, 156, 170) : Color.FromArgb(96, 104, 118);
            if (!Enabled)
            {
                fgTitle = Color.FromArgb(112, fgTitle);
                fgSub = Color.FromArgb(100, fgSub);
            }

            int textX = (int)Math.Round(34f * s);
            var titleRect = new Rectangle(textX, (int)Math.Round(10f * s), Math.Max((int)Math.Round(40f * s), Width - textX - badgeReserved), (int)Math.Round(21f * s));
            TextRenderer.DrawText(g, titleText, titleFont, titleRect, fgTitle,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);

            int subY = (int)Math.Round(33f * s);
            var subRect = new Rectangle(textX, subY, Math.Max((int)Math.Round(40f * s), Width - textX - (int)Math.Round(10f * s)), Math.Max((int)Math.Round(18f * s), Height - subY - (int)Math.Round(7f * s)));
            TextRenderer.DrawText(g, subtitleText, subFont, subRect, fgSub,
                TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);

            PaintFocus(g, fgTitle);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) { titleFont.Dispose(); subFont.Dispose(); badgeFont.Dispose(); }
            base.Dispose(disposing);
        }
    }

    // Left rail step timeline + brand showcase on top of Obsidian Dark Silk V4
    internal sealed class LeftBrandRail : Control
    {
        readonly bool dark, isUpgrade;
        readonly Color accent;
        readonly Font eyebrowFont, titleFont, taglineFont, stepTitleFont, stepSubFont, pillFont;
        int activeStep; // 0 = inspect, 1 = configure, 2 = transfer, 3 = ready
        string gpuSummary = "正在检测显卡…";
        string diskSummary = "";
        bool diskLow;

        internal int ActiveStep
        {
            get { return activeStep; }
            set { if (activeStep != value) { activeStep = value; Invalidate(); } }
        }

        internal string GpuSummary
        {
            get { return gpuSummary; }
            set { if (gpuSummary != value) { gpuSummary = value ?? ""; Invalidate(); } }
        }

        internal void SetDiskSummary(string text, bool low)
        {
            if (diskSummary != text || diskLow != low)
            {
                diskSummary = text ?? "";
                diskLow = low;
                Invalidate();
            }
        }

        internal LeftBrandRail(bool dark, Color accent, bool isUpgrade)
        {
            this.dark = dark;
            this.accent = accent;
            this.isUpgrade = isUpgrade;
            eyebrowFont = new Font("Segoe UI Variable Small", 8.2F, FontStyle.Bold);
            titleFont = new Font("Microsoft YaHei UI", 22F, FontStyle.Bold);
            taglineFont = new Font("Microsoft YaHei UI", 9.0F, FontStyle.Regular);
            stepTitleFont = new Font("Microsoft YaHei UI", 9.2F, FontStyle.Bold);
            stepSubFont = new Font("Microsoft YaHei UI", 8.0F, FontStyle.Regular);
            pillFont = new Font("Microsoft YaHei UI", 8.2F, FontStyle.Regular);
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        }

        protected override void OnPaintBackground(PaintEventArgs e) { UiDraw.PaintPage(this, e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
            float s = g.DpiY / 96f;

            Color ink = dark ? Color.FromArgb(245, 246, 248) : Color.FromArgb(17, 19, 24);
            Color muted = dark ? Color.FromArgb(156, 164, 178) : Color.FromArgb(88, 96, 110);
            Color subtle = dark ? Color.FromArgb(118, 126, 140) : Color.FromArgb(118, 126, 140);

            int padX = (int)Math.Round(28f * s);
            int y = (int)Math.Round(26f * s);

            // Top eyebrow badge
            using (var halo = new SolidBrush(Color.FromArgb(56, accent)))
                g.FillEllipse(halo, padX - 2f * s, y + 3f * s, 12f * s, 12f * s);
            using (var dot = new SolidBrush(accent))
                g.FillEllipse(dot, padX + 0.5f * s, y + 5.5f * s, 7f * s, 7f * s);
            int eyeOff = (int)Math.Round(16f * s);
            TextRenderer.DrawText(g, isUpgrade ? "FORMLOOM · UPGRADE" : "FORMLOOM · SETUP",
                eyebrowFont, new Rectangle(padX + eyeOff, y, Math.Max(1, Width - padX * 2 - eyeOff), (int)Math.Round(18f * s)), accent,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);

            y += (int)Math.Round(42f * s);
            TextRenderer.DrawText(g, "织形", titleFont, new Rectangle(padX, y, Math.Max(1, Width - padX * 2), (int)Math.Round(42f * s)), ink,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);

            y += (int)Math.Round(46f * s);
            string sub = isUpgrade
                ? "原子校验升级向导，保留旧版目录与全部工程数据。"
                : "FH6 涂装与贴图创作工作台\n首次启动引导与运行库配置";
            TextRenderer.DrawText(g, sub, taglineFont, new Rectangle(padX, y, Math.Max(1, Width - padX * 2), (int)Math.Round(46f * s)), muted,
                TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.WordBreak | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);

            // Hairline separator
            y += (int)Math.Round(66f * s);
            using (var sep = new Pen(dark ? Color.FromArgb(30, 255, 255, 255) : Color.FromArgb(26, 17, 19, 24), 1f))
                g.DrawLine(sep, padX, y, Width - padX, y);

            // 3-step vertical timeline
            y += (int)Math.Round(26f * s);
            string[] titles = isUpgrade
                ? new[] { "校验旧版与目标目录", "确认升级档位与数据", "部署新版并原子切换" }
                : new[] { "检测显卡与本机环境", "选择引擎、档位与目录", "下载校验并启动工作台" };
            string[] subs = isUpgrade
                ? new[] { "验证旧版组件完整性，支持复用大包", "数据目录支持独立选择与安全迁移", "SHA-256 全量校验后一键切换启动" }
                : new[] { "自动识别 CUDA / Vulkan 计算能力", "按需准备运行库与 AI 抠图权重", "支持断点续传与本地哈希验签" };

            int stepGap = (int)Math.Round(66f * s);
            int stepTextOff = (int)Math.Round(30f * s);
            for (int i = 0; i < 3; i++)
            {
                bool done = i < activeStep;
                bool current = i == activeStep;
                float cx = padX + 10f * s;
                float cy = y + 10f * s;

                if (i < 2)
                {
                    Color lineColor = done
                        ? Color.FromArgb(145, accent)
                        : (dark ? Color.FromArgb(36, 255, 255, 255) : Color.FromArgb(30, 17, 19, 24));
                    using (var linePen = new Pen(lineColor, 1.5f * s))
                        g.DrawLine(linePen, cx, cy + 12f * s, cx, y + stepGap);
                }

                if (done)
                {
                    Color okGreen = dark ? Color.FromArgb(46, 212, 138) : Color.FromArgb(22, 163, 98);
                    using (var br = new SolidBrush(okGreen))
                        g.FillEllipse(br, cx - 9f * s, cy - 9f * s, 18f * s, 18f * s);
                    using (var ck = new Pen(Color.White, 1.8f * s) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round })
                    {
                        g.DrawLine(ck, cx - 3.6f * s, cy + 0.3f * s, cx - 0.8f * s, cy + 3.2f * s);
                        g.DrawLine(ck, cx - 0.8f * s, cy + 3.2f * s, cx + 4.0f * s, cy - 2.8f * s);
                    }
                }
                else if (current)
                {
                    using (var glow = new SolidBrush(Color.FromArgb(52, accent)))
                        g.FillEllipse(glow, cx - 13f * s, cy - 13f * s, 26f * s, 26f * s);
                    using (var br = new SolidBrush(accent))
                        g.FillEllipse(br, cx - 9f * s, cy - 9f * s, 18f * s, 18f * s);
                    using (var inner = new SolidBrush(Color.White))
                        g.FillEllipse(inner, cx - 3f * s, cy - 3f * s, 6f * s, 6f * s);
                }
                else
                {
                    Color ring = dark ? Color.FromArgb(62, 255, 255, 255) : Color.FromArgb(56, 17, 19, 24);
                    using (var pen = new Pen(ring, 1.4f * s))
                        g.DrawEllipse(pen, cx - 8.5f * s, cy - 8.5f * s, 17f * s, 17f * s);
                }

                Color tCol = (current || done) ? ink : muted;
                TextRenderer.DrawText(g, titles[i], stepTitleFont, new Rectangle(padX + stepTextOff, y, Math.Max(1, Width - padX * 2 - stepTextOff), (int)Math.Round(20f * s)), tCol,
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);
                TextRenderer.DrawText(g, subs[i], stepSubFont, new Rectangle(padX + stepTextOff, y + (int)Math.Round(21f * s), Math.Max(1, Width - padX * 2 - stepTextOff), (int)Math.Round(32f * s)), subtle,
                    TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.WordBreak | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);

                y += stepGap;
            }

            // Bottom hardware / disk status glass card
            int cardH = (int)Math.Round((String.IsNullOrEmpty(diskSummary) ? 54f : 78f) * s);
            var infoRect = new RectangleF(padX, Height - cardH - 24f * s, Width - padX * 2, cardH);
            Color cardBg = dark ? Color.FromArgb(165, 16, 18, 24) : Color.FromArgb(205, 255, 255, 255);
            Color cardBd = dark ? Color.FromArgb(34, 255, 255, 255) : Color.FromArgb(28, 17, 19, 24);
            using (var path = UiDraw.RoundRect(infoRect, 12f * s))
            using (var br = new SolidBrush(cardBg))
            using (var pen = new Pen(cardBd, 1f))
            {
                g.FillPath(br, path);
                g.DrawPath(pen, path);
            }

            Color gpuDot = gpuSummary.Contains("暂无") ? Color.FromArgb(245, 166, 35) : Color.FromArgb(46, 212, 138);
            int row1Y = (int)Math.Round(infoRect.Y + 13f * s);
            using (var br = new SolidBrush(gpuDot))
                g.FillEllipse(br, infoRect.X + 12f * s, row1Y + 5f * s, 7f * s, 7f * s);
            TextRenderer.DrawText(g, gpuSummary, pillFont,
                new Rectangle((int)Math.Round(infoRect.X + 26f * s), row1Y, Math.Max(1, (int)Math.Round(infoRect.Width - 36f * s)), (int)Math.Round(18f * s)), ink,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);

            if (!String.IsNullOrEmpty(diskSummary))
            {
                int row2Y = (int)Math.Round(infoRect.Y + 42f * s);
                Color dDot = diskLow ? accent : Color.FromArgb(120, 165, 245);
                using (var br = new SolidBrush(dDot))
                    g.FillEllipse(br, infoRect.X + 12f * s, row2Y + 5f * s, 7f * s, 7f * s);
                TextRenderer.DrawText(g, diskSummary, pillFont,
                    new Rectangle((int)Math.Round(infoRect.X + 26f * s), row2Y, Math.Max(1, (int)Math.Round(infoRect.Width - 36f * s)), (int)Math.Round(18f * s)), diskLow ? accent : muted,
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                eyebrowFont.Dispose(); titleFont.Dispose(); taglineFont.Dispose();
                stepTitleFont.Dispose(); stepSubFont.Dispose(); pillFont.Dispose();
            }
            base.Dispose(disposing);
        }
    }

    // Smooth 60fps glowing progress bar for active downloads/verifications/extractions
    internal sealed class SmoothProgressBar : Control
    {
        double targetProgress, displayProgress;
        bool active, indeterminate;
        float pulsePhase;
        readonly bool dark;
        readonly Color accent;
        readonly System.Windows.Forms.Timer animTimer = new System.Windows.Forms.Timer();

        internal bool Active
        {
            get { return active; }
            set
            {
                if (active != value)
                {
                    active = value;
                    if (active) animTimer.Start();
                    else animTimer.Stop();
                    Invalidate();
                }
            }
        }

        internal bool Indeterminate
        {
            get { return indeterminate; }
            set { if (indeterminate != value) { indeterminate = value; Invalidate(); } }
        }

        internal double Progress
        {
            get { return targetProgress; }
            set
            {
                double clamped = Math.Max(0d, Math.Min(1d, value));
                if (clamped < targetProgress - 0.15) displayProgress = clamped;
                targetProgress = clamped;
                if (!active) { displayProgress = clamped; Invalidate(); }
            }
        }

        internal SmoothProgressBar(bool dark, Color accent)
        {
            this.dark = dark;
            this.accent = accent;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            animTimer.Interval = 16;
            animTimer.Tick += delegate
            {
                if (!active || IsDisposed) { animTimer.Stop(); return; }
                bool dirty = false;
                if (indeterminate)
                {
                    pulsePhase = (pulsePhase + 0.022f) % 1f;
                    dirty = true;
                }
                else
                {
                    double diff = targetProgress - displayProgress;
                    if (Math.Abs(diff) > 0.0005)
                    {
                        displayProgress += diff * 0.20;
                        if (Math.Abs(targetProgress - displayProgress) <= 0.0008) displayProgress = targetProgress;
                        dirty = true;
                    }
                    pulsePhase = (pulsePhase + 0.014f) % 1f;
                    dirty = true;
                }
                if (dirty) Invalidate();
            };
        }

        protected override void OnPaintBackground(PaintEventArgs e) { UiDraw.PaintPage(this, e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var trackRect = new RectangleF(0.5f, 2f, Width - 1f, Math.Max(4f, Height - 4f));
            Color track = dark ? Color.FromArgb(36, 39, 48) : Color.FromArgb(226, 229, 236);
            using (var tp = UiDraw.Pill(trackRect))
            using (var tb = new SolidBrush(track))
                g.FillPath(tb, tp);

            if (indeterminate)
            {
                float segW = Math.Max(48f, trackRect.Width * 0.28f);
                float x = trackRect.X - segW + (trackRect.Width + segW) * pulsePhase;
                var seg = new RectangleF(Math.Max(trackRect.X, x), trackRect.Y,
                    Math.Min(trackRect.Right, x + segW) - Math.Max(trackRect.X, x), trackRect.Height);
                if (seg.Width > 3f)
                {
                    using (var clip = UiDraw.Pill(trackRect))
                    {
                        g.SetClip(clip);
                        using (var fp = UiDraw.Pill(seg))
                        using (var fb = new SolidBrush(accent))
                            g.FillPath(fb, fp);
                        g.ResetClip();
                    }
                }
                return;
            }

            float filled = (float)(trackRect.Width * Math.Max(0d, Math.Min(1d, displayProgress)));
            if (filled >= 4f)
            {
                var fillRect = new RectangleF(trackRect.X, trackRect.Y, filled, trackRect.Height);
                using (var fp = UiDraw.Pill(fillRect))
                using (var fb = new SolidBrush(accent))
                    g.FillPath(fb, fp);

                // Subtle moving sheen highlight inside active fill
                if (active && filled > 28f)
                {
                    float sheenW = 46f;
                    float sx = fillRect.X - sheenW + (filled + sheenW) * pulsePhase;
                    var sRect = new RectangleF(sx, fillRect.Y, sheenW, fillRect.Height);
                    using (var clip = UiDraw.Pill(fillRect))
                    {
                        g.SetClip(clip);
                        using (var lg = new LinearGradientBrush(sRect, Color.FromArgb(0, Color.White), Color.FromArgb(0, Color.White), 0f))
                        {
                            var blend = new ColorBlend(3);
                            blend.Positions = new[] { 0f, 0.5f, 1f };
                            blend.Colors = new[] { Color.FromArgb(0, Color.White), Color.FromArgb(88, Color.White), Color.FromArgb(0, Color.White) };
                            lg.InterpolationColors = blend;
                            g.FillRectangle(lg, sRect);
                        }
                        g.ResetClip();
                    }
                }
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) animTimer.Dispose();
            base.Dispose(disposing);
        }
    }

    internal sealed class Wizard : Form, IBackdropHost
    {
        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);
        [DllImport("dwmapi.dll")]
        static extern int DwmFlush();
        [DllImport("gdi32.dll")]
        static extern bool GdiFlush();
        [DllImport("user32.dll")]
        static extern bool RedrawWindow(IntPtr hwnd, IntPtr updateRect, IntPtr updateRegion, uint flags);

        readonly Installer installer;
        readonly LeftBrandRail brandRail;
        readonly TextBox target = new TextBox();
        readonly TextBox dataTarget = new TextBox();
        readonly PillButton browse, chooseData, secondary, copyWhitelist, primary;
        readonly bool canChooseData, canChooseMode, showEngines;
        bool migrateSetupData;
        string originalData;
        readonly SelectableCard modeFull, modeMinimal, modeHanddraw;
        readonly SelectableCard cudaChoice, vulkanChoice;
        readonly Label engineCaption, engineHint;
        readonly Label summaryTitle = new Label(), summaryDetail = new Label(), percentLabel = new Label();
        readonly SmoothProgressBar progressBar;
        TableLayoutPanel summaryStack;
        readonly SemaphoreSlim inspectGate = new SemaphoreSlim(1, 1);
        Task<EngineProbe> probeTask;
        EngineProbe engines;
        bool engineLocked;
        string requestedEngine;
        readonly System.Windows.Forms.Timer pathTimer = new System.Windows.Forms.Timer();
        readonly List<IDisposable> ownedResources = new List<IDisposable>();
        readonly bool dark;
        readonly Color ink, paper, surface, muted, muted2, cardFill, cardStroke, accentColor;
        CancellationTokenSource inspection, transfer;
        InstallPlan plan;
        bool inspectRetry, webviewPending, installingWebView, closeWhenStopped, switchingUpgrade;
        Bitmap backdrop;
        bool firstFrameShown, initialCloak;

        T Track<T>(T resource) where T : IDisposable
        {
            if (resource != null) ownedResources.Add(resource);
            return resource;
        }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                const int WS_EX_COMPOSITED = 0x02000000;
                cp.ExStyle |= WS_EX_COMPOSITED;
                return cp;
            }
        }

        internal Wizard(Installer installer, string initialFolder)
        {
            this.installer = installer;
            dark = UiDraw.IsDark();
            accentColor = UiDraw.AccentColor(dark);
            paper = dark ? Color.FromArgb(10, 10, 13) : Color.FromArgb(244, 245, 247);
            surface = dark ? Color.FromArgb(14, 14, 17) : Color.White;
            ink = dark ? Color.FromArgb(244, 245, 248) : Color.FromArgb(17, 19, 24);
            muted = dark ? Color.FromArgb(154, 162, 176) : Color.FromArgb(88, 96, 110);
            muted2 = dark ? Color.FromArgb(112, 120, 134) : Color.FromArgb(124, 132, 146);
            cardFill = dark ? Color.FromArgb(21, 22, 28) : Color.FromArgb(249, 250, 252);
            cardStroke = dark ? Color.FromArgb(36, 255, 255, 255) : Color.FromArgb(28, 17, 19, 24);

            canChooseMode = Program.CanChooseInstallMode();
            showEngines = installer.HasEngineChoices && !Program.IsUpgrade;

            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);

            Text = Program.Title;
            Name = "FirstRunWizard";
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleDimensions = new SizeF(96F, 96F);
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = Track(new Font("Microsoft YaHei UI", 9.5F, FontStyle.Regular));
            BackColor = paper;
            ForeColor = ink;
            var unified = UiDraw.UnifiedClientSize();
            ClientSize = unified;
            MinimumSize = new Size(Math.Min(820, unified.Width), Math.Min(560, unified.Height));
            FormBorderStyle = FormBorderStyle.None;
            MaximizeBox = false;
            try
            {
                Icon appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                if (appIcon != null) Icon = Track(appIcon);
            }
            catch (ArgumentException) { }

            // Root split: Left 310px Obsidian Prism rail | Right flexible crisp workspace
            var split = new PageLayout
            {
                Dock = DockStyle.Fill,
                ColumnCount = 2,
                RowCount = 1,
                Margin = Padding.Empty,
                Padding = Padding.Empty
            };
            split.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 310));
            split.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            split.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            Controls.Add(split);

            // Left Brand & Step Rail (directly on Obsidian Prism backdrop)
            brandRail = new LeftBrandRail(dark, accentColor, Program.IsUpgrade) { Dock = DockStyle.Fill };
            brandRail.MouseDown += (s, e) => { if (e.Button == MouseButtons.Left) UiDraw.BeginWindowDrag(this); };
            split.Controls.Add(brandRail, 0, 0);

            // Right Panel (solid obsidian / crisp white workspace with hairline left divider)
            Color divider = dark ? Color.FromArgb(32, 255, 255, 255) : Color.FromArgb(24, 17, 19, 24);
            var rightHost = new SolidSurfacePanel(surface, divider)
            {
                Dock = DockStyle.Fill,
                Margin = Padding.Empty,
                Padding = new Padding(1, 0, 0, 0)
            };
            split.Controls.Add(rightHost, 1, 0);

            // Right vertical layout: TitleBar (44px) | Scrollable Config Body | Footer Bar (68px)
            var rightStack = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                BackColor = surface,
                ColumnCount = 1,
                RowCount = 3,
                Margin = Padding.Empty,
                Padding = Padding.Empty
            };
            rightStack.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            rightStack.RowStyles.Add(new RowStyle(SizeType.Absolute, 44));
            rightStack.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            rightStack.RowStyles.Add(new RowStyle(SizeType.Absolute, 68));
            rightHost.Controls.Add(rightStack);

            // Top right chrome bar (drag strip + min/close buttons)
            var topBar = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                BackColor = surface,
                ColumnCount = 2,
                RowCount = 1,
                Margin = Padding.Empty,
                Padding = new Padding(26, 6, 12, 0)
            };
            topBar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            topBar.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 74));
            topBar.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

            var topCaption = new Label
            {
                Dock = DockStyle.Fill,
                BackColor = surface,
                ForeColor = muted2,
                Font = Track(new Font("Microsoft YaHei UI", 8.5F)),
                TextAlign = ContentAlignment.MiddleLeft,
                Text = Program.IsUpgrade ? "准备升级并保留现有数据" : "配置运行环境与安装目录"
            };
            topCaption.MouseDown += (s, e) => { if (e.Button == MouseButtons.Left) UiDraw.BeginWindowDrag(this); };
            topBar.MouseDown += (s, e) => { if (e.Button == MouseButtons.Left) UiDraw.BeginWindowDrag(this); };

            var winBtns = new TableLayoutPanel { Dock = DockStyle.Fill, BackColor = surface, ColumnCount = 2, RowCount = 1, Margin = Padding.Empty };
            winBtns.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            winBtns.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            winBtns.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            var minBtn = new ChromeButton(dark, false, accentColor) { Dock = DockStyle.Fill };
            minBtn.Click += (s, e) => { WindowState = FormWindowState.Minimized; };
            var closeBtn = new ChromeButton(dark, true, accentColor) { Dock = DockStyle.Fill };
            closeBtn.Click += (s, e) => { Close(); };
            winBtns.Controls.Add(minBtn, 0, 0);
            winBtns.Controls.Add(closeBtn, 1, 0);
            topBar.Controls.Add(topCaption, 0, 0);
            topBar.Controls.Add(winBtns, 1, 0);
            rightStack.Controls.Add(topBar, 0, 0);

            // Middle scrollable configuration body
            var bodyScroll = new Panel
            {
                Dock = DockStyle.Fill,
                AutoScroll = true,
                BackColor = surface,
                Margin = Padding.Empty,
                Padding = new Padding(26, 4, 26, 8)
            };
            rightStack.Controls.Add(bodyScroll, 0, 1);

            var body = new TableLayoutPanel
            {
                Dock = DockStyle.Top,
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                BackColor = surface,
                ColumnCount = 1,
                Margin = Padding.Empty,
                Padding = Padding.Empty
            };
            body.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            bodyScroll.Controls.Add(body);

            // ---- Section 1: Storage Directories ----
            AddRow(body, SectionHeading("安装与数据目录"), 24);

            browse = new PillButton(dark, Program.IsUpgrade ? "更改…" : "选择…")
            {
                Font = Track(new Font("Microsoft YaHei UI", 8.8F)),
                Dock = DockStyle.Fill,
                Margin = new Padding(8, 1, 0, 1)
            };
            AddRow(body, BuildPathRow("组件目录", target, initialFolder, Program.IsUpgrade, browse, "componentDirectory", "组件位置"), 40);
            AddRow(body, new Panel { BackColor = surface }, 8);

            bool environmentData = !String.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("FORMLOOM_DATA_ROOT"));
            canChooseData = !environmentData;
            originalData = Program.DataRoot();
            migrateSetupData = canChooseData && !Program.IsUpgrade && !Program.CanChooseInitialData();
            string dataCaption = environmentData ? "数据 · 环境" : "数据目录";
            chooseData = new PillButton(dark, "选择…")
            {
                Font = browse.Font,
                Dock = DockStyle.Fill,
                Margin = new Padding(8, 1, 0, 1),
                Name = "pickDataDirectory",
                Enabled = canChooseData
            };
            Label dataTag;
            var dataRow = BuildPathRow(dataCaption, dataTarget, originalData, true, chooseData, "dataDirectory", "数据存放目录", out dataTag);
            chooseData.Click += delegate
            {
                using (var picker = new FolderBrowserDialog())
                {
                    picker.Description = Program.IsUpgrade ? "选择空文件夹。新版打开后确认迁移，旧目录保留。"
                        : migrateSetupData ? "选择空文件夹。打开织形前会确认迁移，原目录保留。"
                        : "选择一个空文件夹存放织形工程与素材。";
                    if (Directory.Exists(dataTarget.Text)) picker.SelectedPath = dataTarget.Text;
                    if (picker.ShowDialog(this) == DialogResult.OK)
                    {
                        try { Installer.EnsureWritableDirectory(picker.SelectedPath, "数据目录"); }
                        catch (Exception ex)
                        {
                            MessageBox.Show(this, Installer.FailureMessage(ex), Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                            return;
                        }
                        dataTarget.Text = picker.SelectedPath;
                        bool changed = !String.Equals(dataTarget.Text, originalData, StringComparison.OrdinalIgnoreCase);
                        dataTag.Text = changed && (Program.IsUpgrade || migrateSetupData) ? "数据 · 迁移" : dataCaption;
                    }
                }
            };
            AddRow(body, dataRow, 40);

            // ---- Section 2: Compute Engine (CUDA / Vulkan) ----
            if (showEngines)
            {
                AddRow(body, new Panel { BackColor = surface }, 14);
                var engineHeader = new TableLayoutPanel
                {
                    Dock = DockStyle.Fill,
                    BackColor = surface,
                    ColumnCount = 2,
                    RowCount = 1,
                    Margin = Padding.Empty
                };
                engineHeader.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
                engineHeader.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 160));
                engineHeader.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

                engineCaption = SectionHeading("计算引擎 · 检测中…");
                engineCaption.Name = "engineAdapter";
                engineCaption.Dock = DockStyle.Fill;
                engineCaption.Margin = Padding.Empty;
                engineCaption.AutoSize = false;
                engineCaption.AutoEllipsis = true;
                engineCaption.UseMnemonic = false;
                var verBadge = new Label
                {
                    Dock = DockStyle.Fill,
                    BackColor = surface,
                    ForeColor = muted2,
                    Font = Track(new Font("Segoe UI Variable Small", 8.2F, FontStyle.Bold)),
                    TextAlign = ContentAlignment.MiddleRight,
                    Text = "Formloom 1.2 · Mark 2.1"
                };
                engineHeader.Controls.Add(engineCaption, 0, 0);
                engineHeader.Controls.Add(verBadge, 1, 0);
                AddRow(body, engineHeader, 24);

                var engineGrid = new TableLayoutPanel
                {
                    Dock = DockStyle.Fill,
                    BackColor = surface,
                    ColumnCount = 2,
                    RowCount = 1,
                    Margin = Padding.Empty
                };
                engineGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
                engineGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
                engineGrid.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

                cudaChoice = EngineCard("cuda", "标准引擎 · CUDA", "NVIDIA RTX / GTX 16 系独显 · 画质与速度更佳", "推荐", 6);
                vulkanChoice = EngineCard("vulkan", "通用引擎 · Vulkan", "AMD / Intel / NVIDIA 跨显卡 · 更省显存", "通用", 0);
                engineGrid.Controls.Add(cudaChoice, 0, 0);
                engineGrid.Controls.Add(vulkanChoice, 1, 0);
                AddRow(body, engineGrid, 66);

                engineHint = new Label
                {
                    Dock = DockStyle.Fill,
                    BackColor = surface,
                    ForeColor = muted,
                    Font = Track(new Font("Microsoft YaHei UI", 8.2F)),
                    TextAlign = ContentAlignment.MiddleLeft,
                    AutoEllipsis = true,
                    UseMnemonic = false,
                    Name = "engineHint",
                    Text = "仅准备所选引擎所需的运行库。"
                };
                AddRow(body, engineHint, 44);
            }

            // ---- Section 3: Install Mode ----
            if (canChooseMode)
            {
                AddRow(body, new Panel { BackColor = surface }, showEngines ? 8 : 14);
                AddRow(body, SectionHeading("安装档位"), 24);
                var modeGrid = new TableLayoutPanel
                {
                    Dock = DockStyle.Fill,
                    BackColor = surface,
                    ColumnCount = 3,
                    RowCount = 1,
                    Margin = Padding.Empty
                };
                modeGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 34));
                modeGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 33));
                modeGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 33));
                modeGrid.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

                string initialMode = Program.SelectedInstallMode ?? Program.InstallMode(Program.DataRoot());
                modeFull = new SelectableCard(dark, accentColor, "完整工作站", "全模块 · 含 AI 抠图", "全功能")
                {
                    Dock = DockStyle.Fill,
                    Margin = new Padding(0, 1, 6, 1),
                    Selected = initialMode != "minimal" && initialMode != "handdraw"
                };
                modeMinimal = new SelectableCard(dark, accentColor, "极简模式", "立绘 · 车标 · 双库", "")
                {
                    Dock = DockStyle.Fill,
                    Margin = new Padding(0, 1, 6, 1),
                    Selected = initialMode == "minimal"
                };
                modeHanddraw = new SelectableCard(dark, accentColor, "纯手绘", "3D/2D 编辑器 · 贴图库", "")
                {
                    Dock = DockStyle.Fill,
                    Margin = new Padding(0, 1, 0, 1),
                    Selected = initialMode == "handdraw"
                };

                modeFull.Click += async delegate { await SwitchMode("full"); };
                modeMinimal.Click += async delegate { await SwitchMode("minimal"); };
                modeHanddraw.Click += async delegate { await SwitchMode("handdraw"); };

                modeGrid.Controls.Add(modeFull, 0, 0);
                modeGrid.Controls.Add(modeMinimal, 1, 0);
                modeGrid.Controls.Add(modeHanddraw, 2, 0);
                AddRow(body, modeGrid, 60);
            }

            // ---- Section 4: Live Summary & Transfer Telemetry Card ----
            AddRow(body, new Panel { BackColor = surface }, 14);
            var summaryCard = new RoundedCard(cardFill, cardStroke, 14f)
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(16, 12, 16, 12),
                Margin = Padding.Empty
            };
            var sumStack = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                BackColor = cardFill,
                ColumnCount = 1,
                RowCount = 3,
                Margin = Padding.Empty
            };
            summaryStack = sumStack;
            sumStack.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            sumStack.RowStyles.Add(new RowStyle(SizeType.Absolute, 26));
            sumStack.RowStyles.Add(new RowStyle(SizeType.Absolute, 4));
            sumStack.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

            var sumHead = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                BackColor = cardFill,
                ColumnCount = 2,
                RowCount = 1,
                Margin = Padding.Empty
            };
            sumHead.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            sumHead.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 68));
            sumHead.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

            summaryTitle.Dock = DockStyle.Fill;
            summaryTitle.BackColor = cardFill;
            summaryTitle.ForeColor = ink;
            summaryTitle.Font = Track(new Font("Microsoft YaHei UI", 9.4F, FontStyle.Bold));
            summaryTitle.TextAlign = ContentAlignment.MiddleLeft;
            summaryTitle.AutoEllipsis = true;
            summaryTitle.UseMnemonic = false;
            summaryTitle.Text = "正在检查所选目录…";

            percentLabel.Dock = DockStyle.Fill;
            percentLabel.BackColor = cardFill;
            percentLabel.ForeColor = accentColor;
            percentLabel.Font = Track(new Font("Segoe UI Variable Small", 9.2F, FontStyle.Bold));
            percentLabel.TextAlign = ContentAlignment.MiddleRight;
            percentLabel.Text = "";

            sumHead.Controls.Add(summaryTitle, 0, 0);
            sumHead.Controls.Add(percentLabel, 1, 0);

            progressBar = new SmoothProgressBar(dark, accentColor)
            {
                Dock = DockStyle.Fill,
                Visible = false,
                Margin = new Padding(0, 2, 0, 2)
            };

            summaryDetail.Dock = DockStyle.Fill;
            summaryDetail.BackColor = cardFill;
            summaryDetail.ForeColor = muted;
            summaryDetail.Font = Track(new Font("Microsoft YaHei UI", 8.5F));
            summaryDetail.TextAlign = ContentAlignment.MiddleLeft;
            summaryDetail.AutoEllipsis = true;
            summaryDetail.UseMnemonic = false;
            summaryDetail.AccessibleName = "准备状态";
            summaryDetail.Text = "校验目录权限、可用磁盘空间与已有组件…";

            sumStack.Controls.Add(sumHead, 0, 0);
            sumStack.Controls.Add(progressBar, 0, 1);
            sumStack.Controls.Add(summaryDetail, 0, 2);
            summaryCard.Controls.Add(sumStack);
            AddRow(body, summaryCard, 110);

            // ---- Footer Action Bar ----
            var footer = new Panel
            {
                Dock = DockStyle.Fill,
                BackColor = surface,
                Margin = Padding.Empty,
                Padding = new Padding(26, 12, 26, 14)
            };
            footer.Paint += (s, e) =>
            {
                using (var pen = new Pen(divider, 1f))
                    e.Graphics.DrawLine(pen, 26f, 0.5f, footer.Width - 26f, 0.5f);
            };
            rightStack.Controls.Add(footer, 0, 2);

            var footerGrid = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                BackColor = surface,
                ColumnCount = 2,
                RowCount = 1,
                Margin = Padding.Empty
            };
            footerGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            footerGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            footerGrid.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            footer.Controls.Add(footerGrid);

            var leftBtns = new FlowLayoutPanel
            {
                Dock = DockStyle.Fill,
                BackColor = surface,
                FlowDirection = FlowDirection.LeftToRight,
                WrapContents = false,
                Margin = Padding.Empty,
                Padding = Padding.Empty
            };
            copyWhitelist = new PillButton(dark, "复制白名单路径")
            {
                Visible = false,
                Font = Track(new Font("Microsoft YaHei UI", 8.8F)),
                Size = new Size(128, 38),
                Margin = new Padding(0, 1, 8, 0)
            };
            copyWhitelist.Click += delegate
            {
                try
                {
                    var lines = new List<string>();
                    string appPath = (target.Text ?? "").Trim();
                    string dataPath = (dataTarget.Text ?? "").Trim();
                    if (appPath.Length > 0) lines.Add("织形程序目录：" + appPath);
                    if (dataPath.Length > 0) lines.Add("织形数据目录：" + dataPath);
                    if (lines.Count > 0)
                    {
                        Clipboard.SetText(String.Join("\r\n", lines));
                        summaryDetail.Text = "已复制程序与数据目录路径，可粘贴添加到安全软件白名单后重试。";
                    }
                }
                catch (Exception)
                {
                    summaryDetail.Text = "未能访问剪贴板，请手动记录上方的组件目录和数据目录。";
                }
            };
            leftBtns.Controls.Add(copyWhitelist);

            var rightBtns = new FlowLayoutPanel
            {
                Dock = DockStyle.Fill,
                BackColor = surface,
                FlowDirection = FlowDirection.RightToLeft,
                WrapContents = false,
                Margin = Padding.Empty,
                Padding = Padding.Empty
            };
            primary = new PillButton(dark, "下载并准备", true)
            {
                Font = Track(new Font("Microsoft YaHei UI", 9.5F, FontStyle.Bold)),
                Size = new Size(164, 40),
                Margin = new Padding(10, 0, 0, 0),
                Enabled = false
            };
            secondary = new PillButton(dark, "退出")
            {
                Font = Track(new Font("Microsoft YaHei UI", 9.2F)),
                Size = new Size(88, 38),
                Margin = new Padding(0, 1, 0, 0)
            };
            rightBtns.Controls.Add(primary);
            rightBtns.Controls.Add(secondary);

            footerGrid.Controls.Add(leftBtns, 0, 0);
            footerGrid.Controls.Add(rightBtns, 1, 0);

            primary.Click += async delegate { await Act(); };
            secondary.Click += delegate { Close(); };
            browse.Click += Choose;
            pathTimer.Interval = 400;
            pathTimer.Tick += async delegate { pathTimer.Stop(); await Inspect(); };
            target.TextChanged += delegate
            {
                if (inspection != null) inspection.Cancel();
                plan = null;
                primary.Enabled = false;
                pathTimer.Stop();
                pathTimer.Start();
            };
            HandleCreated += delegate
            {
                if (!firstFrameShown)
                    initialCloak = SetCloak(true);
                UiDraw.ApplyFramelessStyle(Handle, dark);
            };
            Shown += async delegate
            {
                await Inspect();
                if (!IsDisposed && primary.Enabled)
                {
                    target.Select(0, 0);
                    target.ScrollToCaret();
                    primary.Focus();
                }
            };
            FormClosing += OnWizardClosing;
            FormClosed += delegate { pathTimer.Stop(); if (inspection != null) inspection.Cancel(); };
        }

        void SetProgressVisible(bool visible)
        {
            progressBar.Visible = visible;
            if (summaryStack != null && summaryStack.RowStyles.Count > 1)
                summaryStack.RowStyles[1].Height = visible ? 16 : 4;
        }

        Label SectionHeading(string text)
        {
            return new Label
            {
                Text = text,
                BackColor = surface,
                ForeColor = ink,
                Font = Track(new Font("Microsoft YaHei UI", 9.0F, FontStyle.Bold)),
                TextAlign = ContentAlignment.MiddleLeft
            };
        }

        Control BuildPathRow(string labelText, TextBox box, string initial, bool readOnly, PillButton btn, string ctrlName, string accName)
        {
            Label unused;
            return BuildPathRow(labelText, box, initial, readOnly, btn, ctrlName, accName, out unused);
        }

        Control BuildPathRow(string labelText, TextBox box, string initial, bool readOnly, PillButton btn, string ctrlName, string accName, out Label tagLabel)
        {
            var row = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                BackColor = surface,
                ColumnCount = 2,
                RowCount = 1,
                Margin = Padding.Empty
            };
            row.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            row.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 86));
            row.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

            var card = new RoundedCard(cardFill, cardStroke, 11f)
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(12, 6, 12, 6),
                Margin = new Padding(0, 1, 0, 1)
            };
            var inner = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                BackColor = cardFill,
                ColumnCount = 2,
                RowCount = 1,
                Margin = Padding.Empty
            };
            inner.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 84));
            inner.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            inner.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

            tagLabel = new Label
            {
                Dock = DockStyle.Fill,
                BackColor = cardFill,
                ForeColor = muted2,
                Font = Track(new Font("Microsoft YaHei UI", 8.4F, FontStyle.Bold)),
                TextAlign = ContentAlignment.MiddleLeft,
                AutoEllipsis = true,
                Text = labelText
            };

            box.AccessibleName = accName;
            box.Name = ctrlName;
            box.BorderStyle = BorderStyle.None;
            box.BackColor = cardFill;
            box.ForeColor = ink;
            box.Font = Track(new Font("Microsoft YaHei UI", 9.0F));
            box.Dock = DockStyle.Fill;
            box.Margin = new Padding(4, 5, 0, 0);
            box.Text = initial;
            box.ReadOnly = readOnly;

            inner.Controls.Add(tagLabel, 0, 0);
            inner.Controls.Add(box, 1, 0);
            card.Controls.Add(inner);

            row.Controls.Add(card, 0, 0);
            row.Controls.Add(btn, 1, 0);
            return row;
        }

        static void AddRow(TableLayoutPanel table, Control control, int height)
        {
            int row = table.RowStyles.Count;
            table.RowCount = row + 1;
            table.RowStyles.Add(new RowStyle(SizeType.Absolute, height));
            control.Dock = DockStyle.Fill;
            control.Margin = Padding.Empty;
            table.Controls.Add(control, 0, row);
        }

        async Task SwitchMode(string mode)
        {
            if (transfer != null || switchingUpgrade) return;
            bool isFull = mode == "full", isMin = mode == "minimal", isHand = mode == "handdraw";
            if ((isFull && modeFull.Selected) || (isMin && modeMinimal.Selected) || (isHand && modeHanddraw.Selected)) return;
            Program.SelectedInstallMode = mode;
            modeFull.Selected = isFull;
            modeMinimal.Selected = isMin;
            modeHanddraw.Selected = isHand;
            await Inspect();
        }

        SelectableCard EngineCard(string engine, string title, string sub, string badge, int rightGap)
        {
            var card = new SelectableCard(dark, accentColor, title, sub, badge)
            {
                Name = "engine-" + engine,
                AccessibleRole = AccessibleRole.RadioButton,
                Dock = DockStyle.Fill,
                Margin = new Padding(0, 1, rightGap, 1),
                Enabled = false
            };
            card.Click += async delegate
            {
                if (!card.Enabled || card.Selected || transfer != null || switchingUpgrade) return;
                requestedEngine = engine;
                await Inspect();
            };
            return card;
        }

        void RefreshEngines()
        {
            if (engines == null || IsDisposed) return;
            string selected = installer.SelectedEngine;
            bool editable = !engineLocked && transfer == null && !switchingUpgrade;
            cudaChoice.Selected = selected == "cuda";
            vulkanChoice.Selected = selected == "vulkan";
            cudaChoice.Enabled = editable && engines.HasCuda;
            vulkanChoice.Enabled = editable && engines.HasVulkan;
            cudaChoice.BadgeText = engines.HasCuda ? "推荐" : "不可用";
            vulkanChoice.BadgeText = engines.HasVulkan ? "跨显卡" : "不可用";
            foreach (var button in new[] { cudaChoice, vulkanChoice })
                button.AccessibleName = button.TitleText + (button.Selected ? "，已选中" : "");
            string title = engineLocked ? "已安装 · 切换请选新目录" : "计算引擎";
            string cap = engines.Caption(selected);
            engineCaption.Text = cap.Replace("计算引擎", title);
            engineHint.Text = engines.Explain(selected).Replace("\n", " ");
            brandRail.GpuSummary = cap.Replace("计算引擎 · ", "GPU · ");
        }

        bool SetCloak(bool cloak)
        {
            const int DWMWA_CLOAK = 13;
            int value = cloak ? 1 : 0;
            try { return DwmSetWindowAttribute(Handle, DWMWA_CLOAK, ref value, sizeof(int)) == 0; }
            catch (DllNotFoundException) { return false; }
            catch (EntryPointNotFoundException) { return false; }
        }

        protected override void OnShown(EventArgs e)
        {
            try
            {
                base.OnShown(e);
                if (IsDisposed || !IsHandleCreated) return;
                PerformLayout();
                const uint paintClientFrameAndChildren = 0x0001 | 0x0004 | 0x0080 | 0x0100 | 0x0400;
                RedrawWindow(Handle, IntPtr.Zero, IntPtr.Zero, paintClientFrameAndChildren);
                GdiFlush();
                if (initialCloak) DwmFlush();
            }
            finally
            {
                firstFrameShown = true;
                if (initialCloak && !IsDisposed && IsHandleCreated)
                {
                    initialCloak = false;
                    if (!SetCloak(false)) RecreateHandle();
                }
            }
        }

        protected override void OnPaintBackground(PaintEventArgs e) { PaintBackdrop(this, e); }

        public void PaintBackdrop(Control child, PaintEventArgs e)
        {
            UiDraw.PaintHostBackdrop(this, child, e, ref backdrop, dark);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (backdrop != null) { backdrop.Dispose(); backdrop = null; }
                pathTimer.Dispose();
                inspectGate.Dispose();
                foreach (var res in ownedResources) res.Dispose();
                ownedResources.Clear();
            }
            base.Dispose(disposing);
        }

        void Choose(object sender, EventArgs args)
        {
            using (var picker = new FolderBrowserDialog())
            {
                picker.Description = Program.IsUpgrade ? "选择新版程序的存放位置"
                    : "选择组件存放位置，也可以直接选择已有的织形程序目录。";
                var previous = new DirectoryInfo(Program.BundleRoot);
                if (Directory.Exists(target.Text)) previous = new DirectoryInfo(target.Text);
                picker.SelectedPath = previous.FullName;
                if (picker.ShowDialog(this) == DialogResult.OK)
                    target.Text = Program.IsUpgrade ? Program.UpgradeFolder(picker.SelectedPath)
                        : Program.Destination(picker.SelectedPath);
            }
        }

        static string SizeText(long value)
        {
            if (value < 1024 * 1024) return (value / 1024d).ToString("0.#") + " KiB";
            return (value / (1024d * 1024d)).ToString("0.#") + " MiB";
        }

        async Task Inspect()
        {
            if (IsDisposed || transfer != null) return;
            if (inspection != null) inspection.Cancel();
            var cancel = new CancellationTokenSource();
            inspection = cancel;
            plan = null;
            inspectRetry = false;
            copyWhitelist.Visible = false;
            primary.Enabled = false;
            brandRail.ActiveStep = 0;
            progressBar.Active = true;
            progressBar.Indeterminate = true;
            SetProgressVisible(true);
            percentLabel.Text = "";
            summaryTitle.Text = "正在检查所选目录…";
            summaryDetail.ForeColor = muted;
            summaryDetail.Text = "正在校验路径权限与现有组件指纹…";
            try
            {
                string path = target.Text.Trim();
                if (!Path.IsPathRooted(path) || Path.GetFullPath(path).Equals(Path.GetPathRoot(path), StringComparison.OrdinalIgnoreCase))
                    throw new IOException("请输入完整的组件文件夹路径，或点击「选择…」。");
                if (Program.IsUpgrade) Program.ValidateUpgradeFolder(path);
                bool needWebView = !Program.HasWebView();
                IProgress<InstallProgress> watch = new Progress<InstallProgress>(p => {
                    if (inspection == cancel && !cancel.IsCancellationRequested && !IsDisposed)
                        summaryDetail.Text = p.Display;
                });
                await inspectGate.WaitAsync(cancel.Token);
                try
                {
                    if (showEngines)
                    {
                        if (probeTask == null) probeTask = EngineProbe.Detect();
                        var detected = await probeTask;
                        if (cancel.IsCancellationRequested || IsDisposed) return;
                        string installed = await Task.Run(() => installer.InstalledEngine(Path.GetFullPath(path)));
                        if (cancel.IsCancellationRequested || IsDisposed) return;
                        engines = detected;
                        engineLocked = installed != null;
                        installer.SelectEngine(installed ?? requestedEngine ?? engines.Recommended);
                        RefreshEngines();
                    }
                    else
                    {
                        brandRail.GpuSummary = Program.IsUpgrade ? "升级模式 · 保留原引擎配置" : "标准引擎 · CUDA";
                    }
                    var scanned = await Task.Run(() => installer.Inspect(Path.GetFullPath(path), needWebView, cancel.Token, watch.Report));
                    if (cancel.IsCancellationRequested || IsDisposed) return;
                    plan = scanned;
                }
                finally
                {
                    try { inspectGate.Release(); }
                    catch (ObjectDisposedException) { }
                }
                SetPlan(needWebView);
            }
            catch (OperationCanceledException) { }
            catch (ObjectDisposedException) { }
            catch (Exception ex)
            {
                if (!cancel.IsCancellationRequested && !IsDisposed)
                {
                    progressBar.Active = false;
                    SetProgressVisible(false);
                    percentLabel.Text = "";
                    summaryTitle.Text = "暂时无法检查组件";
                    var cause = ex.GetBaseException();
                    summaryDetail.ForeColor = accentColor;
                    summaryDetail.Text = cause is PathTooLongException ? Installer.LocationTooLong(target.Text.Trim()).Message : Installer.FailureMessage(ex);
                    copyWhitelist.Visible = true;
                    inspectRetry = true;
                    primary.Text = "重新检查";
                    primary.Enabled = true;
                }
            }
            finally { if (inspection == cancel) inspection = null; cancel.Dispose(); }
        }

        void SetPlan(bool needWebView)
        {
            copyWhitelist.Visible = false;
            progressBar.Active = false;
            progressBar.Indeterminate = false;
            SetProgressVisible(false);
            percentLabel.Text = "";
            webviewPending = needWebView && plan.Missing.Count == 0;
            bool lowDisk = plan.Missing.Count > 0 && plan.AvailableFreeBytes.HasValue && plan.RequiredBytes > 0
                && plan.AvailableFreeBytes.Value < plan.RequiredBytes;

            if (plan.AvailableFreeBytes.HasValue)
            {
                string need = plan.RequiredBytes > 0 ? (" / 需约 " + Installer.FormatSpace(plan.RequiredBytes)) : "";
                brandRail.SetDiskSummary("磁盘可用 · " + Installer.FormatSpace(plan.AvailableFreeBytes.Value) + need, lowDisk);
            }
            else
            {
                brandRail.SetDiskSummary("", false);
            }

            if (plan.Missing.Count > 0)
            {
                brandRail.ActiveStep = 1;
                string remote = String.Join("、", plan.Missing.Where(m => m.DownloadBytes > 0).Select(m => m.Name));
                string local = String.Join("、", plan.Missing.Where(m => m.DownloadBytes == 0).Select(m => m.Name));
                summaryTitle.Text = remote.Length > 0 ? ("需下载 " + SizeText(plan.DownloadBytes) + "  ·  " + remote) : ("本地可准备  ·  " + local);
                summaryDetail.ForeColor = lowDisk ? accentColor : muted;
                if (lowDisk)
                {
                    summaryDetail.Text = "磁盘剩余空间不足（当前可用 " + Installer.FormatSpace(plan.AvailableFreeBytes.Value)
                        + "，预计需要 " + Installer.FormatSpace(plan.RequiredBytes) + "），请换选其他磁盘。";
                }
                else
                {
                    string extra = (remote.Length > 0 && local.Length > 0) ? ("随包附带：" + local + " · ") : "";
                    summaryDetail.Text = needWebView
                        ? (extra + "本机缺少 WebView2，准备完成后将提示安装界面组件。")
                        : (Program.IsUpgrade ? ("旧版来源：" + Program.UpgradeSource) : (extra + "支持断点续传与 SHA-256 逐文件验签。"));
                }
                primary.Text = lowDisk ? "磁盘空间不足" : (Program.IsUpgrade ? "开始升级" : plan.DownloadBytes > 0 ? "下载并准备" : "准备本地组件");
                primary.Enabled = !lowDisk;
                return;
            }
            else if (webviewPending)
            {
                brandRail.ActiveStep = 2;
                summaryDetail.ForeColor = muted;
                summaryTitle.Text = "织形组件已齐全 · 待安装 WebView2";
                summaryDetail.Text = "点击右侧按钮，使用已校验的微软官方安装程序配置界面运行环境。";
                primary.Text = "安装界面组件";
            }
            else
            {
                brandRail.ActiveStep = 3;
                summaryDetail.ForeColor = muted;
                summaryTitle.Text = "全部组件校验就绪";
                summaryDetail.Text = Program.IsUpgrade ? "旧版目录仍会保留。请先关闭运行中的旧版，再切换打开新版。"
                    : "一切准备完毕，下次双击便携版即可秒开工作台。";
                primary.Text = Program.IsUpgrade ? "切换并打开新版" : "打开织形";
            }
            primary.Enabled = true;
        }

        async Task Act()
        {
            if (switchingUpgrade) return;
            if (transfer != null)
            {
                if (!installingWebView)
                {
                    transfer.Cancel();
                    primary.Text = "正在取消…";
                    primary.Enabled = false;
                }
                return;
            }
            if (inspectRetry) { await Inspect(); return; }
            if (plan == null) return;
            copyWhitelist.Visible = false;
            var install = plan;
            if (!webviewPending && install.Missing.Count == 0)
            {
                try
                {
                    if (Program.IsUpgrade)
                    {
                        switchingUpgrade = true;
                        browse.Enabled = chooseData.Enabled = primary.Enabled = secondary.Enabled = false;
                        if (canChooseMode) modeFull.Enabled = modeMinimal.Enabled = modeHanddraw.Enabled = false;
                        SetProgressVisible(true);
                        progressBar.Active = true;
                        progressBar.Indeterminate = true;
                        percentLabel.Text = "";
                        summaryTitle.Text = "正在切换至新版织形…";
                        summaryDetail.ForeColor = muted;
                        summaryDetail.Text = "正在确认工程库与快捷方式状态…";
                        string selectedData = dataTarget.Text;
                        try { await Task.Run(() => Program.CommitUpgrade(install.AppFolder, selectedData)); }
                        finally
                        {
                            switchingUpgrade = false;
                            if (!IsDisposed)
                            {
                                progressBar.Active = false;
                                progressBar.Indeterminate = false;
                                SetProgressVisible(false);
                                browse.Enabled = secondary.Enabled = true;
                                chooseData.Enabled = canChooseData;
                                if (canChooseMode) modeFull.Enabled = modeMinimal.Enabled = modeHanddraw.Enabled = true;
                            }
                        }
                    }
                    else
                    {
                        string selected = dataTarget.Text;
                        bool changed = !String.Equals(originalData, selected, StringComparison.OrdinalIgnoreCase);
                        if (!String.Equals(originalData, Program.DataRoot(), StringComparison.OrdinalIgnoreCase))
                            throw new IOException("数据目录已在其他窗口更改。请重新打开向导。");
                        if (changed && migrateSetupData && MessageBox.Show(this,
                            "将现有数据复制到新目录，验证成功后使用新位置。原目录会保留。\n\n原目录：" + originalData +
                            "\n新目录：" + selected, "确认迁移数据目录", MessageBoxButtons.OKCancel,
                            MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
                        switchingUpgrade = true;
                        RefreshEngines();
                        browse.Enabled = target.Enabled = chooseData.Enabled = primary.Enabled = secondary.Enabled = false;
                        if (canChooseMode) modeFull.Enabled = modeMinimal.Enabled = modeHanddraw.Enabled = false;
                        try
                        {
                            if (changed)
                            {
                                summaryTitle.Text = migrateSetupData ? "正在迁移数据目录…" : "正在确认数据目录…";
                                summaryDetail.Text = "复制并校验现有工程与贴图，原目录保持不动…";
                                if (migrateSetupData)
                                    await Task.Run(() => Program.MigrateSetupData(originalData, selected, install.AppFolder));
                                else
                                    Program.SaveInitialData(selected, install.AppFolder);
                                originalData = Program.DataRoot();
                                migrateSetupData = true;
                                plan = await Task.Run(() => installer.Inspect(install.AppFolder, false, CancellationToken.None));
                                if (plan.Missing.Count != 0)
                                {
                                    SetPlan(false);
                                    return;
                                }
                            }
                            summaryTitle.Text = "正在启动织形工作台…";
                            summaryDetail.Text = "即将自动关闭安装引导窗口。";
                            Program.Remember(install.AppFolder);
                            await Task.Run(() => Program.OpenProduct(install.AppFolder, true));
                        }
                        finally
                        {
                            switchingUpgrade = false;
                            RefreshEngines();
                            browse.Enabled = target.Enabled = primary.Enabled = secondary.Enabled = true;
                            chooseData.Enabled = canChooseData;
                            if (canChooseMode) modeFull.Enabled = modeMinimal.Enabled = modeHanddraw.Enabled = true;
                        }
                    }
                    Close();
                }
                catch (PathTooLongException) { summaryTitle.Text = "无法完成操作"; summaryDetail.ForeColor = accentColor; summaryDetail.Text = "目录太深，请选择离盘符更近的文件夹。"; copyWhitelist.Visible = true; primary.Enabled = true; }
                catch (Exception ex) { summaryTitle.Text = "无法完成操作"; summaryDetail.ForeColor = accentColor; summaryDetail.Text = Installer.FailureMessage(ex); copyWhitelist.Visible = true; primary.Enabled = true; }
                return;
            }
            var stop = new CancellationTokenSource();
            transfer = stop;
            brandRail.ActiveStep = 2;
            RefreshEngines();
            installingWebView = webviewPending;
            SetProgressVisible(true);
            progressBar.Active = true;
            progressBar.Indeterminate = installingWebView;
            progressBar.Progress = 0d;
            percentLabel.Text = installingWebView ? "" : "0%";
            primary.Text = installingWebView ? "正在安装…" : "取消准备";
            primary.Enabled = !installingWebView;
            browse.Enabled = target.Enabled = chooseData.Enabled = false;
            if (canChooseMode) modeFull.Enabled = modeMinimal.Enabled = modeHanddraw.Enabled = false;
            secondary.Enabled = false;
            summaryTitle.Text = installingWebView ? "正在安装 Microsoft WebView2…" : "正在准备组件…";
            summaryDetail.ForeColor = muted;
            summaryDetail.Text = installingWebView ? "请等待微软官方界面组件安装程序完成…" : "已启用自动断点续传与 SHA-256 校验…";
            bool ready = false;
            try
            {
                if (installingWebView)
                    await Task.Run(() => Program.InstallWebView(install.WebViewInstaller));
                else
                {
                    IProgress<InstallProgress> watch = new Progress<InstallProgress>(p =>
                    {
                        if (IsDisposed || transfer != stop || stop.IsCancellationRequested) return;
                        summaryTitle.Text = p.Message ?? "正在准备组件…";
                        if (p.Total > 0)
                        {
                            double frac = Math.Max(0d, Math.Min(1d, (double)p.Completed / p.Total));
                            progressBar.Indeterminate = false;
                            progressBar.Progress = frac;
                            percentLabel.Text = (int)(frac * 100d) + "%";
                            summaryDetail.Text = p.DetailText;
                        }
                        else
                        {
                            progressBar.Indeterminate = true;
                            percentLabel.Text = "";
                            summaryDetail.Text = "正在校验与整理组件…";
                        }
                    });
                    await Task.Run(() => installer.Apply(install, watch.Report, stop.Token));
                }
                ready = true;
            }
            catch (OperationCanceledException)
            {
                summaryTitle.Text = "已取消准备";
                summaryDetail.Text = "已下载的分片已保留，稍后点击重试可继续。";
            }
            catch (Exception ex)
            {
                summaryTitle.Text = "准备过程中遇到问题";
                summaryDetail.ForeColor = accentColor;
                summaryDetail.Text = Installer.FailureMessage(ex);
                copyWhitelist.Visible = true;
            }
            finally
            {
                transfer = null;
                RefreshEngines();
                installingWebView = false;
                stop.Dispose();
                if (!IsDisposed)
                {
                    browse.Enabled = target.Enabled = secondary.Enabled = primary.Enabled = true;
                    chooseData.Enabled = canChooseData;
                    if (canChooseMode) modeFull.Enabled = modeMinimal.Enabled = modeHanddraw.Enabled = true;
                    progressBar.Active = false;
                    progressBar.Indeterminate = false;
                    progressBar.Progress = ready ? 1d : 0d;
                    if (!ready)
                    {
                        SetProgressVisible(false);
                        percentLabel.Text = "";
                    }
                    primary.Text = "重试";
                    if (closeWhenStopped) { Close(); }
                }
            }
            if (ready && !IsDisposed && !closeWhenStopped)
            {
                await Inspect();
                if (Program.IsUpgrade && !IsDisposed && plan != null && plan.Missing.Count == 0 && !webviewPending)
                    await Act();
            }
        }

        void OnWizardClosing(object sender, FormClosingEventArgs e)
        {
            if (switchingUpgrade) { e.Cancel = true; return; }
            if (transfer == null) return;
            e.Cancel = true;
            closeWhenStopped = true;
            if (!installingWebView)
            {
                transfer.Cancel();
                summaryTitle.Text = "正在安全中止…";
            }
        }
    }
}
