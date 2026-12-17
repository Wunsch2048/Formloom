using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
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
            // Windows 11 rounded corners (DWMWA_WINDOW_CORNER_PREFERENCE = 33, DWMWCP_ROUND = 2)
            int corner = 2;
            try { DwmSetWindowAttribute(hwnd, 33, ref corner, sizeof(int)); } catch { }
        }

        internal static Control CreateTitleBar(Form form, bool dark, bool showSteps = false)
        {
            var bar = new PageLayout
            {
                Dock = DockStyle.Top,
                Height = 52,
                ColumnCount = 5,
                RowCount = 1,
                Margin = Padding.Empty,
                Padding = new Padding(24, 8, 14, 0)
            };
            bar.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 180));
            bar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            bar.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 96));
            bar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            bar.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 76));
            bar.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

            var brandMark = new BrandStrip(dark, "FORMLOOM · 织形");
            brandMark.Dock = DockStyle.Fill;
            brandMark.MouseDown += (s, e) => { if (e.Button == MouseButtons.Left) BeginWindowDrag(form); };

            var dragL = new PageLabel { Dock = DockStyle.Fill, Margin = Padding.Empty };
            dragL.MouseDown += (s, e) => { if (e.Button == MouseButtons.Left) BeginWindowDrag(form); };
            var dragR = new PageLabel { Dock = DockStyle.Fill, Margin = Padding.Empty };
            dragR.MouseDown += (s, e) => { if (e.Button == MouseButtons.Left) BeginWindowDrag(form); };
            bar.MouseDown += (s, e) => { if (e.Button == MouseButtons.Left) BeginWindowDrag(form); };

            Control center = showSteps ? (Control)new StepDotsStrip(dark) : new PageLabel();
            center.Dock = DockStyle.Fill;
            center.MouseDown += (s, e) => { if (e.Button == MouseButtons.Left) BeginWindowDrag(form); };

            var winBtns = new PageLayout { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 1, Margin = Padding.Empty };
            winBtns.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            winBtns.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            winBtns.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

            var minBtn = new ChromeButton(dark, false);
            minBtn.Dock = DockStyle.Fill;
            minBtn.Click += (s, e) => { form.WindowState = FormWindowState.Minimized; };

            var closeBtn = new ChromeButton(dark, true);
            closeBtn.Dock = DockStyle.Fill;
            closeBtn.Click += (s, e) => { form.Close(); };

            winBtns.Controls.Add(minBtn, 0, 0);
            winBtns.Controls.Add(closeBtn, 1, 0);

            bar.Controls.Add(brandMark, 0, 0);
            bar.Controls.Add(dragL, 1, 0);
            bar.Controls.Add(center, 2, 0);
            bar.Controls.Add(dragR, 3, 0);
            bar.Controls.Add(winBtns, 4, 0);
            return bar;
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

        // Each child HWND paints its own opaque slice of the same background.
        // WinForms simulated transparency would recursively paint ancestor windows.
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
            }
            var host = control.FindForm() as IBackdropHost;
            if (host == null) e.Graphics.Clear(control.BackColor);
            else host.PaintBackdrop(control, e);
        }

        internal static bool IsDark()
        {
            try
            {
                string data = Program.DataRoot();
                if (Path.IsPathRooted(data))
                {
                    var path = Path.Combine(data, "desktop-host.settings.json");
                    if (File.Exists(path))
                    {
                        var settings = new JavaScriptSerializer().DeserializeObject(File.ReadAllText(path))
                            as Dictionary<string, object>;
                        object theme;
                        if (settings != null && settings.TryGetValue("theme", out theme))
                        {
                            if (Object.Equals(theme, "dark")) return true;
                            if (Object.Equals(theme, "light")) return false;
                        }
                    }
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }

            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
                    return key != null && Object.Equals(key.GetValue("AppsUseLightTheme"), 0);
            }
            catch (System.Security.SecurityException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
        }

        internal static Size UnifiedClientSize()
        {
            var area = Screen.PrimaryScreen != null ? Screen.PrimaryScreen.WorkingArea : new Rectangle(0, 0, 1440, 900);
            int maxW = Math.Max(720, area.Width - 64);
            int maxH = Math.Max(540, area.Height - 64);
            int w = Math.Min(1440, maxW);
            int h = Math.Min(900, maxH);
            return new Size(w, h);
        }

        internal static void ApplyDarkTitleBar(IntPtr hwnd, bool dark)
        {
            if (!dark) return;
            int val = 1;
            try { DwmSetWindowAttribute(hwnd, 20, ref val, sizeof(int)); } catch { }
        }

        internal static void PaintHostBackdrop(Form form, Control child, PaintEventArgs e, ref Bitmap cache, bool dark)
        {
            var size = form.ClientSize;
            if (size.Width < 1 || size.Height < 1) return;
            if (cache == null || cache.Size != size)
            {
                if (cache != null) cache.Dispose();
                cache = new Bitmap(size.Width, size.Height);
                using (var g = Graphics.FromImage(cache)) DrawBackdrop(g, size, dark);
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
            int w = size.Width, h = size.Height;
            if (w < 1 || h < 1) return;
            using (var pxBmp = new Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format24bppRgb))
            {
                var rect = new Rectangle(0, 0, w, h);
                var data = pxBmp.LockBits(rect, System.Drawing.Imaging.ImageLockMode.WriteOnly, System.Drawing.Imaging.PixelFormat.Format24bppRgb);
                try
                {
                    int stride = data.Stride;
                    byte[] buf = new byte[stride * h];
                    float invW = 1f / Math.Max(1, w - 1);
                    float invH = 1f / Math.Max(1, h - 1);
                    float aspect = (float)w / Math.Max(1, h);

                    for (int y = 0; y < h; y++)
                    {
                        float v = 1f - y * invH; // match WebGL vUv.y (bottom=0, top=1)
                        int rowOff = y * stride;
                        for (int x = 0; x < w; x++)
                        {
                            float u = x * invW;
                            float r, gr, b;
                            if (dark)
                            {
                                // Soft wave fold matching BootBackdrop's Graphite / Silver / Crimson stipple
                                float px = (u - 0.5f) * aspect * 1.45f;
                                float py = (v - 0.5f) * 1.45f;
                                float fx = Clamp01(u + 0.14f * (float)Math.Sin(py * 2.2f + 0.8f) + 0.08f * (float)Math.Cos(px * 1.9f - 0.5f));
                                float fy = Clamp01(v + 0.14f * (float)Math.Cos(px * 2.1f + 0.4f) - 0.08f * (float)Math.Sin(py * 1.8f + 1.1f));

                                float sx = Smoothstep(0.14f, 0.88f, fx);
                                float sxTop = Smoothstep(0.05f, 0.95f, fx);
                                float sy = Smoothstep(0.06f, 0.94f, fy);

                                // Moody Graphite / Brushed Steel / Oxblood Crimson matching OKLab BootBackdrop exposure
                                float br = 0.036f + (0.640f - 0.036f) * sx;
                                float bg = 0.038f + (0.088f - 0.038f) * sx;
                                float bb = 0.044f + (0.118f - 0.044f) * sx;

                                float tr = 0.115f + (0.430f - 0.115f) * sxTop;
                                float tg = 0.135f + (0.475f - 0.135f) * sxTop;
                                float tb = 0.195f + (0.555f - 0.195f) * sxTop;

                                r = br + (tr - br) * sy;
                                gr = bg + (tg - bg) * sy;
                                b = bb + (tb - bb) * sy;

                                // Gentle center dim so open-canvas typography & translucent cards pop crisply
                                float dx = (u - 0.5f) * 1.12f;
                                float dy = (v - 0.5f) * 1.38f;
                                float dist = (float)Math.Sqrt(dx * dx + dy * dy);
                                float dim = 1f - Smoothstep(0.62f, 0.08f, dist) * 0.52f;
                                r *= dim; gr *= dim; b *= dim;

                                // Interleaved gradient noise + 4-level stipple quantization (matching BootBackdrop)
                                float ign1 = (52.9829189f * ((x * 0.06711056f + y * 0.00583715f) % 1f)) % 1f;
                                float ign2 = (52.9829189f * (((x + 5) * 0.06711056f + (y + 11) * 0.00583715f) % 1f)) % 1f;
                                float n = (ign1 * 0.68f + ign2 * 0.32f) % 1f;
                                float qr = (float)Math.Floor(r * 3f + n) / 3f;
                                float qg = (float)Math.Floor(gr * 3f + n) / 3f;
                                float qb = (float)Math.Floor(b * 3f + n) / 3f;
                                r = Clamp01(r + (qr - r) * 0.56f);
                                gr = Clamp01(gr + (qg - gr) * 0.56f);
                                b = Clamp01(b + (qb - b) * 0.56f);
                            }
                            else
                            {
                                // Light theme: silky white paper center + soft ink-wash clouds at edges
                                float dx = (u - 0.5f) * 1.08f;
                                float dy = (v - 0.5f) * 1.28f;
                                float dist = (float)Math.Sqrt(dx * dx + dy * dy);
                                float wave = 0.5f + 0.28f * (float)Math.Sin(u * 6.2f + Math.Cos(v * 5.1f))
                                    + 0.22f * (float)Math.Cos(v * 7.4f - Math.Sin(u * 4.6f));
                                float centerClear = Smoothstep(0.76f, 0.14f, dist);
                                float wash = Clamp01(0.56f + wave * 0.22f + centerClear * 0.36f);
                                float val = 0.72f + (0.992f - 0.72f) * Smoothstep(0.32f, 0.92f, wash);
                                r = val; gr = val; b = Math.Min(1f, val + 0.004f);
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
            // Subtle frameless outer rim
            Color rim = dark ? Color.FromArgb(46, 255, 255, 255) : Color.FromArgb(36, 17, 19, 23);
            using (var pen = new Pen(rim, 1f))
                g.DrawRectangle(pen, 0.5f, 0.5f, w - 1f, h - 1f);
        }
    }

    internal sealed class BrandStrip : Control
    {
        readonly bool dark;
        readonly string caption;

        internal BrandStrip(bool dark, string caption)
        {
            this.dark = dark;
            this.caption = caption;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            Font = new Font("Segoe UI Variable Small", 8.5F, FontStyle.Bold);
            Width = 180;
        }

        protected override void OnPaintBackground(PaintEventArgs e) { UiDraw.PaintPage(this, e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
            float cy = Height / 2f;
            using (var dot = new SolidBrush(Color.FromArgb(215, 25, 33)))
                g.FillEllipse(dot, 2f, cy - 3.5f, 7f, 7f);
            Color fg = dark ? Color.FromArgb(210, 245, 246, 248) : Color.FromArgb(200, 17, 19, 24);
            TextRenderer.DrawText(g, caption, Font, new Rectangle(16, 0, Width - 16, Height), fg,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
        }
    }

    internal sealed class StepDotsStrip : Control
    {
        readonly bool dark;

        internal StepDotsStrip(bool dark)
        {
            this.dark = dark;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        }

        protected override void OnPaintBackground(PaintEventArgs e) { UiDraw.PaintPage(this, e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            float cy = Height / 2f;
            float totalW = 22f + 7f + 6f + 7f + 6f + 7f + 6f;
            float x = (Width - totalW) / 2f;
            using (var active = new SolidBrush(Color.FromArgb(215, 25, 33)))
            using (var pill = UiDraw.Pill(new RectangleF(x, cy - 3f, 22f, 6f)))
                g.FillPath(active, pill);
            x += 29f;
            Color mutedDot = dark ? Color.FromArgb(56, 245, 246, 248) : Color.FromArgb(56, 17, 19, 24);
            using (var br = new SolidBrush(mutedDot))
            {
                for (int i = 0; i < 3; i++)
                {
                    g.FillEllipse(br, x, cy - 3f, 6f, 6f);
                    x += 13f;
                }
            }
        }
    }

    internal sealed class ChromeButton : Control
    {
        bool hovered, pressed;
        readonly bool dark, isClose;

        internal ChromeButton(bool dark, bool isClose)
        {
            this.dark = dark;
            this.isClose = isClose;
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
            var rect = new RectangleF(2f, 2f, Width - 4f, Height - 4f);
            if (hovered)
            {
                Color bg = isClose
                    ? Color.FromArgb(pressed ? 210 : 185, 215, 25, 33)
                    : (dark ? Color.FromArgb(pressed ? 48 : 34, 255, 255, 255) : Color.FromArgb(pressed ? 34 : 22, 17, 19, 23));
                using (var path = UiDraw.RoundRect(rect, 8f))
                using (var br = new SolidBrush(bg))
                    g.FillPath(br, path);
            }
            Color fg = (hovered && isClose)
                ? Color.White
                : (dark ? Color.FromArgb(hovered ? 245 : 175, 243, 244, 246) : Color.FromArgb(hovered ? 240 : 165, 17, 19, 23));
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
                ControlPaint.DrawFocusRectangle(graphics, Rectangle.Inflate(ClientRectangle, -12, -5), color, BackColor);
        }
    }

    internal sealed class PillButton : ActionButton
    {
        bool hovered, pressed, selected;
        readonly Color fill, fillHover, fillSelected, stroke, strokeHover, strokeSelected, ink;

        internal bool Selected
        {
            get { return selected; }
            set { if (selected != value) { selected = value; Invalidate(); } }
        }

        internal PillButton(bool dark, string text)
        {
            Text = text;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw |
                ControlStyles.Selectable, true);
            Cursor = Cursors.Hand;
            fill = dark ? Color.FromArgb(148, 18, 20, 26) : Color.FromArgb(178, 255, 255, 255);
            fillHover = dark ? Color.FromArgb(182, 28, 31, 40) : Color.FromArgb(215, 255, 255, 255);
            fillSelected = dark ? Color.FromArgb(165, 52, 18, 22) : Color.FromArgb(210, 255, 244, 245);
            stroke = dark ? Color.FromArgb(36, 255, 255, 255) : Color.FromArgb(28, 17, 19, 24);
            strokeHover = dark ? Color.FromArgb(68, 255, 255, 255) : Color.FromArgb(58, 17, 19, 24);
            strokeSelected = Color.FromArgb(215, 25, 33);
            ink = dark ? Color.FromArgb(236, 238, 244) : Color.FromArgb(22, 25, 32);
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
            if (pressed && Enabled) rect.Inflate(-0.5f, -0.5f);
            Color bg = selected ? fillSelected : (hovered && Enabled ? fillHover : fill);
            Color bd = selected ? strokeSelected : (hovered && Enabled ? strokeHover : stroke);
            Color fg = Enabled ? ink : Color.FromArgb(105, ink);

            using (var path = UiDraw.Pill(rect))
            using (var br = new SolidBrush(Enabled ? bg : Color.FromArgb(140, bg)))
            using (var pen = new Pen(Enabled ? bd : Color.FromArgb(110, bd), selected ? 1.4f : 1f))
            {
                g.FillPath(br, path);
                g.DrawPath(pen, path);
            }
            TextRenderer.DrawText(g, Text, Font, ClientRectangle, fg,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
            PaintFocus(g, fg);
        }
    }

    internal sealed class FuseProgressButton : ActionButton
    {
        bool hovered, pressed, active;
        double progress, displayProgress;
        readonly System.Windows.Forms.Timer animTimer = new System.Windows.Forms.Timer();
        readonly bool dark;
        readonly Color fillIdle, fillHover, fillActive, strokeIdle, strokeHover, inkIdle, inkActive, trackColor, accentColor, glowColor;

        internal bool Active
        {
            get { return active; }
            set
            {
                if (active != value)
                {
                    active = value;
                    if (active)
                    {
                        displayProgress = Math.Max(0.035, progress);
                        animTimer.Start();
                    }
                    else
                    {
                        animTimer.Stop();
                        displayProgress = progress;
                    }
                    Invalidate();
                }
            }
        }

        internal double Progress
        {
            get { return progress; }
            set
            {
                double clamped = Math.Max(0d, Math.Min(1d, value));
                if (progress != clamped)
                {
                    // Clean reset when a new phase restarts from 0%
                    if (clamped < progress - 0.15) displayProgress = Math.Max(0.035, clamped);
                    progress = clamped;
                    if (!active) { displayProgress = clamped; Invalidate(); }
                }
            }
        }

        internal FuseProgressButton(bool dark)
        {
            this.dark = dark;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw |
                ControlStyles.Selectable, true);
            Cursor = Cursors.Hand;
            animTimer.Interval = 16;
            animTimer.Tick += delegate
            {
                if (!active || IsDisposed) { animTimer.Stop(); return; }
                double target = Math.Max(0.035, progress);
                double diff = target - displayProgress;
                if (Math.Abs(diff) > 0.0008)
                {
                    displayProgress += diff * 0.22;
                    if (Math.Abs(target - displayProgress) <= 0.001) displayProgress = target;
                    Invalidate();
                }
            };
            // High-contrast solid pill idle (matching Onboarding .fl-onboard-cta), dark matte + glowing fuse when active
            fillIdle = dark ? Color.FromArgb(245, 246, 248) : Color.FromArgb(17, 19, 24);
            fillHover = dark ? Color.FromArgb(255, 255, 255) : Color.FromArgb(34, 38, 46);
            fillActive = dark ? Color.FromArgb(28, 30, 35) : Color.FromArgb(24, 26, 31);
            strokeIdle = dark ? Color.FromArgb(245, 246, 248) : Color.FromArgb(17, 19, 24);
            strokeHover = dark ? Color.FromArgb(255, 255, 255) : Color.FromArgb(48, 52, 62);
            inkIdle = dark ? Color.FromArgb(11, 12, 15) : Color.FromArgb(249, 249, 251);
            inkActive = Color.FromArgb(244, 245, 247);
            trackColor = dark ? Color.FromArgb(56, 255, 255, 255) : Color.FromArgb(56, 255, 255, 255);
            accentColor = dark ? Color.FromArgb(47, 212, 139) : Color.FromArgb(34, 197, 94);
            glowColor = Color.FromArgb(62, accentColor);
        }

        protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); hovered = true; Invalidate(); }
        protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); hovered = false; pressed = false; Invalidate(); }
        protected override void OnMouseDown(MouseEventArgs e) { base.OnMouseDown(e); if (e.Button == MouseButtons.Left) { pressed = true; Invalidate(); } }
        protected override void OnMouseUp(MouseEventArgs e) { base.OnMouseUp(e); pressed = false; Invalidate(); }
        protected override void OnTextChanged(EventArgs e) { base.OnTextChanged(e); Invalidate(); }
        protected override void OnEnabledChanged(EventArgs e) { base.OnEnabledChanged(e); Cursor = Enabled ? Cursors.Hand : Cursors.Default; Invalidate(); }

        protected override void OnPaintBackground(PaintEventArgs e) { UiDraw.PaintPage(this, e); }

        static void DrawBorderProgress(Graphics g, RectangleF r, double frac, Color color, Color glow, float width)
        {
            if (frac <= 0.001) return;
            float radius = r.Height / 2f;
            float straight = Math.Max(0f, r.Width - r.Height);
            float arcLen = (float)(Math.PI * radius);
            float perimeter = 2f * straight + 2f * arcLen;
            float target = (float)(Math.Min(1d, frac) * perimeter);
            float cx = r.X + r.Width / 2f;

            using (var path = new GraphicsPath())
            {
                float rem = target;
                float s1 = Math.Min(rem, straight / 2f);
                if (s1 > 0f) { path.AddLine(cx, r.Y, cx + s1, r.Y); rem -= s1; }
                if (rem > 0f && arcLen > 0f)
                {
                    float distance = Math.Min(rem, arcLen);
                    float sweep = distance / arcLen * 180f;
                    path.AddArc(r.Right - r.Height, r.Y, r.Height, r.Height, -90f, sweep);
                    rem -= distance;
                }
                if (rem > 0f && straight > 0f)
                {
                    float s3 = Math.Min(rem, straight);
                    path.AddLine(r.Right - radius, r.Bottom, r.Right - radius - s3, r.Bottom);
                    rem -= s3;
                }
                if (rem > 0f && arcLen > 0f)
                {
                    float distance = Math.Min(rem, arcLen);
                    float sweep = distance / arcLen * 180f;
                    path.AddArc(r.X, r.Y, r.Height, r.Height, 90f, sweep);
                    rem -= distance;
                }
                if (rem > 0f && straight > 0f)
                {
                    float s5 = Math.Min(rem, straight / 2f);
                    path.AddLine(r.X + radius, r.Y, r.X + radius + s5, r.Y);
                }
                using (var glowPen = new Pen(glow, width + 3.2f) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round })
                using (var pen = new Pen(color, width) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round })
                {
                    g.DrawPath(glowPen, path);
                    g.DrawPath(pen, path);
                }
            }
        }

        static void DrawGlyph(Graphics g, float x, float cy, bool isCancel, Color color)
        {
            using (var pen = new Pen(color, 1.55f) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round })
            {
                if (isCancel)
                {
                    float r = 4.2f;
                    g.DrawLine(pen, x + 1f, cy - r, x + 1f + 2f * r, cy + r);
                    g.DrawLine(pen, x + 1f + 2f * r, cy - r, x + 1f, cy + r);
                }
                else
                {
                    // Clean download tray icon
                    float cx = x + 6f;
                    g.DrawLine(pen, cx, cy - 5.2f, cx, cy + 2.2f);
                    g.DrawLine(pen, cx - 3.2f, cy - 0.8f, cx, cy + 2.4f);
                    g.DrawLine(pen, cx + 3.2f, cy - 0.8f, cx, cy + 2.4f);
                    g.DrawLine(pen, cx - 5f, cy + 5.2f, cx + 5f, cy + 5.2f);
                }
            }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

            var rect = new RectangleF(3f, 3f, Width - 6f, Height - 6f);
            Color bg = active ? fillActive : (hovered ? fillHover : fillIdle);
            Color bd = hovered ? strokeHover : strokeIdle;
            Color fg = active ? inkActive : inkIdle;
            if (!Enabled)
            {
                bg = Color.FromArgb(120, bg);
                fg = Color.FromArgb(130, fg);
                bd = Color.FromArgb(90, bd);
            }
            else if (pressed)
            {
                rect.Inflate(-0.6f, -0.6f);
            }

            using (var pill = UiDraw.Pill(rect))
            using (var brush = new SolidBrush(bg))
                g.FillPath(brush, pill);

            if (active)
            {
                using (var pill = UiDraw.Pill(rect))
                using (var track = new Pen(trackColor, 1.6f))
                    g.DrawPath(track, pill);
                DrawBorderProgress(g, rect, Math.Max(0.035, displayProgress), accentColor, glowColor, 2.0f);
            }
            else
            {
                using (var pill = UiDraw.Pill(rect))
                using (var pen = new Pen(bd, 1f))
                    g.DrawPath(pen, pill);
            }

            // Center icon + label cleanly together
            var textSize = TextRenderer.MeasureText(g, Text, Font, Size, TextFormatFlags.NoPadding);
            int iconW = 13, gap = 7;
            int totalW = iconW + gap + textSize.Width;
            int startX = (Width - totalW) / 2;
            DrawGlyph(g, startX, Height / 2f, active, fg);
            var textRect = new Rectangle(startX + iconW + gap, 0, textSize.Width + 4, Height);
            TextRenderer.DrawText(g, Text, Font, textRect, fg,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
            PaintFocus(g, fg);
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
        readonly TextBox target = new TextBox();
        readonly TextBox dataTarget = new TextBox();
        readonly PillButton chooseData;
        readonly bool canChooseData;
        bool migrateSetupData;
        string originalData;
        readonly PillButton browse, secondary, copyWhitelist, modeFull, modeMinimal, modeHanddraw;
        readonly bool canChooseMode, showEngines;
        readonly PillButton cudaChoice, vulkanChoice;
        readonly Label engineCaption, engineHint;
        readonly SemaphoreSlim inspectGate = new SemaphoreSlim(1, 1);
        Task<EngineProbe> probeTask;
        EngineProbe engines;
        bool engineLocked;
        string requestedEngine;
        readonly FuseProgressButton primary;
        readonly Label heading = new PageLabel(), components = new Label(), status = new PageLabel();
        readonly System.Windows.Forms.Timer pathTimer = new System.Windows.Forms.Timer();
        readonly bool dark;
        readonly Color ink, paper, muted, muted2, cardFill, cardStroke, dotColor, accentRed;
        CancellationTokenSource inspection, transfer;
        InstallPlan plan;
        bool inspectRetry, webviewPending, installingWebView, closeWhenStopped;
        Bitmap backdrop;
        bool firstFrameShown, initialCloak;

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                // Composite the complete child window tree before Windows presents it.
                const int WS_EX_COMPOSITED = 0x02000000;
                cp.ExStyle |= WS_EX_COMPOSITED;
                return cp;
            }
        }

        internal Wizard(Installer installer, string initialFolder)
        {
            this.installer = installer;
            dark = UiDraw.IsDark();
            paper = dark ? Color.FromArgb(10, 10, 12) : Color.FromArgb(247, 248, 250);
            ink = dark ? Color.FromArgb(243, 244, 246) : Color.FromArgb(17, 19, 23);
            muted = dark ? Color.FromArgb(156, 163, 175) : Color.FromArgb(85, 93, 107);
            muted2 = dark ? Color.FromArgb(100, 108, 121) : Color.FromArgb(138, 147, 163);
            cardFill = dark ? Color.FromArgb(20, 22, 28) : Color.White;
            cardStroke = dark ? Color.FromArgb(36, 255, 255, 255) : Color.FromArgb(28, 17, 19, 24);
            dotColor = dark ? Color.FromArgb(22, 255, 255, 255) : Color.FromArgb(20, 17, 19, 23);
            accentRed = dark ? Color.FromArgb(215, 25, 33) : Color.FromArgb(215, 25, 33);

            browse = new PillButton(dark, Program.IsUpgrade ? "更改位置…" : "选择文件夹…");
            secondary = new PillButton(dark, "退出");
            copyWhitelist = new PillButton(dark, "复制白名单路径") { Visible = false };
            modeFull = new PillButton(dark, "完整工作站（全部模块）");
            modeMinimal = new PillButton(dark, "极简模式（生图·图标·贴图库）");
            modeHanddraw = new PillButton(dark, "纯手绘（仅编辑器·贴图库）");
            canChooseMode = Program.CanChooseInstallMode();
            showEngines = installer.HasEngineChoices && !Program.IsUpgrade;
            if (showEngines)
            {
                modeFull.Text = "完整工作站（含 AI 抠图）";
                modeMinimal.Text = "极简模式（生图·图标·库）";
                modeHanddraw.Text = "纯手绘（编辑器·贴图库）";
            }
            primary = new FuseProgressButton(dark);

            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);

            Text = Program.Title;
            Name = "FirstRunWizard";
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = new Font("Segoe UI Variable Text", 9.5F, FontStyle.Regular);
            if (!Font.Name.Contains("Segoe")) Font = new Font("Microsoft YaHei UI", 9.5F);
            BackColor = paper;
            ForeColor = ink;
            var unified = UiDraw.UnifiedClientSize();
            ClientSize = unified;
            MinimumSize = new Size(Math.Min(720, unified.Width), Math.Min(540, unified.Height));
            FormBorderStyle = FormBorderStyle.None;
            MaximizeBox = false;
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (ArgumentException) { }

            var stage = new PageLayout { Dock = DockStyle.Fill, ColumnCount = 3, RowCount = 3, Margin = Padding.Empty, Padding = Padding.Empty };
            stage.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            stage.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 650));
            stage.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            stage.RowStyles.Add(new RowStyle(SizeType.Percent, 50));
            int pageHeight = showEngines ? (canChooseMode ? 610 : 542) : (canChooseMode ? 526 : 458);
            stage.RowStyles.Add(new RowStyle(SizeType.Absolute, pageHeight));
            stage.RowStyles.Add(new RowStyle(SizeType.Percent, 50));
            // On smaller or high-DPI screens keep all rows and footer actions reachable without clipping.
            var scroll = new Panel { Dock = DockStyle.Fill, AutoScroll = true, BackColor = paper, Margin = Padding.Empty };
            stage.MinimumSize = new Size(670, pageHeight);
            stage.Dock = DockStyle.None;
            scroll.Controls.Add(stage);
            scroll.ClientSizeChanged += delegate { stage.Size = scroll.ClientSize; };
            stage.Size = scroll.ClientSize;
            Control body = scroll;
            Controls.Add(body);
            Controls.Add(UiDraw.CreateTitleBar(this, dark, false));
            body.BringToFront();

            // Open-canvas layout directly on the stipple/watercolor backdrop (matching Onboarding.tsx)
            var layout = new PageLayout
            {
                Dock = DockStyle.Fill,
                ColumnCount = 1,
                Margin = Padding.Empty,
                Padding = Padding.Empty
            };
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            stage.Controls.Add(layout, 1, 1);

            // Centered crimson kicker + big title + subtitle
            var brand = new PageLabel
            {
                Text = Program.IsUpgrade ? "FORMLOOM · 升级准备" : "FORMLOOM · 首次运行准备",
                Font = new Font("Segoe UI Variable Small", 8.5F, FontStyle.Bold),
                ForeColor = accentRed
            };
            Add(layout, brand, 22);
            brand.TextAlign = ContentAlignment.MiddleCenter;

            heading.Font = new Font("Microsoft YaHei UI", 22F, FontStyle.Bold);
            heading.ForeColor = ink;
            heading.Text = Program.IsUpgrade ? "准备升级织形" : "准备首次运行";
            Add(layout, heading, 46);
            heading.TextAlign = ContentAlignment.MiddleCenter;

            var subtitle = new PageLabel
            {
                Text = Program.IsUpgrade
                    ? "确认新版目录与安装档位，验证就绪后自动切换并保留旧版数据。"
                    : "确认组件存放位置与安装档位，准备完成后即刻进入织形工作台。",
                Font = new Font("Microsoft YaHei UI", 9.5F),
                ForeColor = muted
            };
            if (!showEngines)
            {
                Add(layout, subtitle, 30);
                subtitle.TextAlign = ContentAlignment.MiddleCenter;
            }
            else subtitle.Dispose();
            Add(layout, new PageLabel(), showEngines ? 6 : 14);

            Add(layout, LabelFor("组件存放目录", 9F, true), 26);

            // Path row: rounded input card + rounded pill browse button
            var paths = new PageLayout { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 1, Margin = Padding.Empty };
            paths.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            paths.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 122));
            paths.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            var inputCard = new RoundedCard(cardFill, cardStroke, 12f) { Dock = DockStyle.Fill, Padding = new Padding(12, 9, 12, 7), Margin = new Padding(0, 1, 10, 1) };
            target.AccessibleName = "组件位置";
            target.Name = "componentDirectory";
            target.BorderStyle = BorderStyle.None;
            target.BackColor = cardFill;
            target.ForeColor = ink;
            target.Font = new Font("Microsoft YaHei UI", 9.5F);
            target.Dock = DockStyle.Fill;
            target.Text = initialFolder;
            target.ReadOnly = Program.IsUpgrade;
            inputCard.Controls.Add(target);
            browse.Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Regular);
            browse.Dock = DockStyle.Fill;
            browse.Margin = new Padding(0, 1, 0, 1);
            paths.Controls.Add(inputCard, 0, 0);
            paths.Controls.Add(browse, 1, 0);
            Add(layout, paths, 42);

            bool environmentData = !String.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("FORMLOOM_DATA_ROOT"));
            canChooseData = !environmentData;
            originalData = Program.DataRoot();
            migrateSetupData = canChooseData && !Program.IsUpgrade && !Program.CanChooseInitialData();
            string directoryCaption = environmentData ? "数据存放目录（由启动环境指定）" :
                migrateSetupData ? "数据存放目录（更换位置时可迁移现有数据）" : "数据存放目录";
            var dataLabel = LabelFor(directoryCaption, 9F, true);
            Add(layout, dataLabel, 26);
            var dataPaths = new PageLayout { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 1, Margin = Padding.Empty };
            dataPaths.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            dataPaths.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 122));
            dataPaths.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            var dataCard = new RoundedCard(cardFill, cardStroke, 12f)
                { Dock = DockStyle.Fill, Padding = new Padding(12, 9, 12, 7), Margin = new Padding(0, 1, 10, 1) };
            dataTarget.AccessibleName = "数据存放目录";
            dataTarget.Name = "dataDirectory";
            dataTarget.BorderStyle = BorderStyle.None;
            dataTarget.BackColor = cardFill;
            dataTarget.ForeColor = ink;
            dataTarget.Font = target.Font;
            dataTarget.Dock = DockStyle.Fill;
            dataTarget.Text = originalData;
            dataTarget.ReadOnly = true;
            dataCard.Controls.Add(dataTarget);
            dataPaths.Controls.Add(dataCard, 0, 0);
            chooseData = new PillButton(dark, "选择文件夹…")
                { Font = browse.Font, Dock = DockStyle.Fill, Margin = browse.Margin, Name = "pickDataDirectory",
                    Enabled = canChooseData };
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
                        try
                        {
                            Installer.EnsureWritableDirectory(picker.SelectedPath, "数据目录");
                        }
                        catch (Exception ex)
                        {
                            MessageBox.Show(this, Installer.FailureMessage(ex), Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                            return;
                        }
                        dataTarget.Text = picker.SelectedPath;
                        bool changed = !String.Equals(dataTarget.Text, originalData, StringComparison.OrdinalIgnoreCase);
                        dataLabel.Text = changed && Program.IsUpgrade ? "数据存放目录（新版打开后确认迁移，旧目录保留）" :
                            changed && migrateSetupData ? "数据存放目录（打开前确认迁移，原目录保留）" : directoryCaption;
                    }
                }
            };
            dataPaths.Controls.Add(chooseData, 1, 0);
            Add(layout, dataPaths, 42);

            if (canChooseMode)
            {
                Add(layout, LabelFor("安装模式", 9F, true), 26);
                var modeRow = new PageLayout { Dock = DockStyle.Fill, ColumnCount = 3, RowCount = 1, Margin = Padding.Empty };
                modeRow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 34));
                modeRow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 33));
                modeRow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 33));
                modeRow.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
                string initialMode = Program.SelectedInstallMode ?? Program.InstallMode(Program.DataRoot());
                modeFull.Font = new Font("Microsoft YaHei UI", 8.5F);
                modeFull.Dock = DockStyle.Fill;
                modeFull.Margin = new Padding(0, 1, 6, 1);
                modeFull.Selected = initialMode != "minimal" && initialMode != "handdraw";
                modeMinimal.Font = new Font("Microsoft YaHei UI", 8.5F);
                modeMinimal.Dock = DockStyle.Fill;
                modeMinimal.Margin = new Padding(0, 1, 6, 1);
                modeMinimal.Selected = initialMode == "minimal";
                modeHanddraw.Font = new Font("Microsoft YaHei UI", 8.5F);
                modeHanddraw.Dock = DockStyle.Fill;
                modeHanddraw.Margin = new Padding(0, 1, 0, 1);
                modeHanddraw.Selected = initialMode == "handdraw";
                modeFull.Click += async delegate
                {
                    if (transfer != null || switchingUpgrade || modeFull.Selected) return;
                    Program.SelectedInstallMode = "full";
                    modeFull.Selected = true;
                    modeMinimal.Selected = false;
                    modeHanddraw.Selected = false;
                    await Inspect();
                };
                modeMinimal.Click += async delegate
                {
                    if (transfer != null || switchingUpgrade || modeMinimal.Selected) return;
                    Program.SelectedInstallMode = "minimal";
                    modeFull.Selected = false;
                    modeMinimal.Selected = true;
                    modeHanddraw.Selected = false;
                    await Inspect();
                };
                modeHanddraw.Click += async delegate
                {
                    if (transfer != null || switchingUpgrade || modeHanddraw.Selected) return;
                    Program.SelectedInstallMode = "handdraw";
                    modeFull.Selected = false;
                    modeMinimal.Selected = false;
                    modeHanddraw.Selected = true;
                    await Inspect();
                };
                modeRow.Controls.Add(modeFull, 0, 0);
                modeRow.Controls.Add(modeMinimal, 1, 0);
                modeRow.Controls.Add(modeHanddraw, 2, 0);
                Add(layout, modeRow, 42);
            }

            if (showEngines)
            {
                engineCaption = LabelFor("计算引擎 · 正在检测显卡…", 9F, true);
                engineCaption.Name = "engineAdapter";
                engineCaption.AutoEllipsis = true;
                engineCaption.UseMnemonic = false;
                var engineTitle = new PageLayout { ColumnCount = 2, RowCount = 1 };
                engineTitle.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
                engineTitle.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 176));
                engineTitle.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
                engineCaption.Dock = DockStyle.Fill;
                engineCaption.Margin = Padding.Empty;
                engineCaption.TextAlign = ContentAlignment.MiddleLeft;
                var engineVersion = LabelFor("Formloom 1.2 · Mark 2.0", 9F, true);
                engineVersion.Dock = DockStyle.Fill;
                engineVersion.Margin = Padding.Empty;
                engineVersion.TextAlign = ContentAlignment.MiddleRight;
                engineTitle.Controls.Add(engineCaption, 0, 0);
                engineTitle.Controls.Add(engineVersion, 1, 0);
                Add(layout, engineTitle, 28);
                var choices = new PageLayout { ColumnCount = 2, RowCount = 1 };
                choices.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
                choices.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
                choices.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
                cudaChoice = EngineButton("cuda", "标准引擎（CUDA · 推荐）", 8);
                vulkanChoice = EngineButton("vulkan", "通用引擎（Vulkan · 实验性）", 0);
                choices.Controls.Add(cudaChoice, 0, 0);
                choices.Controls.Add(vulkanChoice, 1, 0);
                Add(layout, choices, 42);
                engineHint = LabelFor("仅准备所选引擎所需的运行库。", 9F, false);
                engineHint.Name = "engineHint";
                engineHint.ForeColor = ink;
                Add(layout, engineHint, 64);
            }

            // Rounded translucent component summary card with clean breathing room above
            Color glassFill = dark ? Color.FromArgb(146, 16, 18, 24) : Color.FromArgb(178, 255, 255, 255);
            Color glassStroke = dark ? Color.FromArgb(34, 255, 255, 255) : Color.FromArgb(26, 17, 19, 24);
            var infoCard = new RoundedCard(glassFill, glassStroke, 14f) { Dock = DockStyle.Fill, Padding = new Padding(18, 12, 18, 12) };
            components.Dock = DockStyle.Fill;
            components.BackColor = Color.Transparent;
            components.ForeColor = ink;
            components.Font = new Font("Microsoft YaHei UI", 9.5F);
            components.TextAlign = ContentAlignment.MiddleLeft;
            components.Text = "正在检查所选目录…";
            infoCard.Controls.Add(components);
            Add(layout, infoCard, showEngines ? 86 : 98);
            infoCard.Margin = new Padding(0, showEngines ? 4 : 14, 0, 4);

            status.ForeColor = muted;
            status.Font = new Font("Microsoft YaHei UI", 9F);
            status.AutoEllipsis = true;
            status.AccessibleName = "准备状态";
            Add(layout, status, 44);

            // Footer action bar: sleek pill secondary + FuseProgressButton primary
            var actions = new PageActions
            {
                Dock = DockStyle.Fill,
                FlowDirection = FlowDirection.RightToLeft,
                WrapContents = false,
                Margin = Padding.Empty,
                Padding = new Padding(0, 12, 0, 0)
            };
            primary.Text = "下载并准备";
            primary.Font = new Font("Microsoft YaHei UI", 9.5F, FontStyle.Bold);
            primary.Size = new Size(164, 42);
            primary.Margin = new Padding(10, 0, 0, 0);
            secondary.Font = new Font("Microsoft YaHei UI", 9.5F, FontStyle.Regular);
            secondary.Size = new Size(86, 40);
            secondary.Margin = new Padding(0, 1, 0, 0);
            copyWhitelist.Font = new Font("Microsoft YaHei UI", 9.0F, FontStyle.Regular);
            copyWhitelist.Size = new Size(134, 40);
            copyWhitelist.Margin = new Padding(10, 1, 0, 0);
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
                        status.Text = "已复制程序与数据目录路径，可粘贴添加到安全软件白名单后重试。";
                    }
                }
                catch (Exception)
                {
                    status.Text = "未能访问剪贴板，请手动记录上方的组件目录和数据目录。";
                }
            };
            actions.Controls.Add(primary);
            actions.Controls.Add(secondary);
            actions.Controls.Add(copyWhitelist);
            Add(layout, actions, 60);

            primary.Enabled = false;
            primary.Click += async delegate { await Act(); };
            secondary.Click += delegate { if (transfer != null) transfer.Cancel(); else Close(); };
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
                // Keep the complete window, including its caption, off the desktop
                // while WinForms creates its independent child HWNDs.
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
            FormClosed += delegate { pathTimer.Dispose(); if (inspection != null) inspection.Cancel(); };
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
                // Finish the initial layout and paint synchronously. Component
                // inspection can keep running; "checking" is a complete first view.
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

        protected override void OnPaintBackground(PaintEventArgs e)
        {
            PaintBackdrop(this, e);
        }

        public void PaintBackdrop(Control child, PaintEventArgs e)
        {
            UiDraw.PaintHostBackdrop(this, child, e, ref backdrop, dark);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && backdrop != null) { backdrop.Dispose(); backdrop = null; }
            base.Dispose(disposing);
        }

        static void Add(TableLayoutPanel layout, Control control, int height)
        {
            int row = layout.RowStyles.Count;
            layout.RowCount = row + 1;
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, height));
            control.Dock = DockStyle.Fill;
            control.Margin = Padding.Empty;
            var label = control as Label;
            if (label != null) label.TextAlign = ContentAlignment.MiddleLeft;
            layout.Controls.Add(control, 0, row);
        }

        Label LabelFor(string text, float size, bool bold)
        {
            return new PageLabel
            {
                Text = text,
                Font = new Font("Microsoft YaHei UI", size, bold ? FontStyle.Bold : FontStyle.Regular),
                ForeColor = bold ? ink : muted2
            };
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

        PillButton EngineButton(string engine, string label, int gap)
        {
            var button = new PillButton(dark, label)
            {
                Name = "engine-" + engine, AccessibleRole = AccessibleRole.RadioButton,
                Dock = DockStyle.Fill, Margin = new Padding(0, 1, gap, 1),
                Font = browse.Font, Enabled = false
            };
            button.Click += async delegate
            {
                if (!button.Enabled || button.Selected || transfer != null || switchingUpgrade) return;
                requestedEngine = engine;
                await Inspect();
            };
            return button;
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
            cudaChoice.Text = engines.HasCuda ? "标准引擎（CUDA · 推荐）" : "标准引擎（CUDA）";
            foreach (var button in new[] { cudaChoice, vulkanChoice })
                button.AccessibleName = button.Text + (button.Selected ? "，已选中" : "");
            string title = engineLocked ? "已安装 · 切换请选择新目录" : "计算引擎";
            engineCaption.Text = engines.Caption(selected).Replace("计算引擎", title);
            engineHint.Text = engines.Explain(selected);
        }

        async Task Inspect()
        {
            if (IsDisposed || transfer != null) return;
            if (inspection != null) inspection.Cancel();
            var cancel = new CancellationTokenSource();
            inspection = cancel;
            plan = null;
            inspectRetry = false;
            primary.Enabled = false;
            primary.Active = false;
            primary.Progress = 0;
            components.Text = "正在检查所选目录…";
            status.Text = "";
            try
            {
                string path = target.Text.Trim();
                if (!Path.IsPathRooted(path) || Path.GetFullPath(path).Equals(Path.GetPathRoot(path), StringComparison.OrdinalIgnoreCase))
                    throw new IOException("请输入完整的组件文件夹路径，或点击「选择文件夹」。");
                if (Program.IsUpgrade) Program.ValidateUpgradeFolder(path);
                bool needWebView = !Program.HasWebView();
                IProgress<InstallProgress> watch = new Progress<InstallProgress>(p => {
                    if (inspection == cancel && !cancel.IsCancellationRequested && !IsDisposed)
                        status.Text = p.Display;
                });
                // A selection change invalidates the old plan immediately. Wait for the
                // old inventory reader to leave before redirecting the shared installer.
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
                    var scanned = await Task.Run(() => installer.Inspect(Path.GetFullPath(path), needWebView, cancel.Token, watch.Report));
                    if (cancel.IsCancellationRequested || IsDisposed) return;
                    plan = scanned;
                }
                finally { inspectGate.Release(); }
                SetPlan(needWebView);
            }
            catch (OperationCanceledException) { }
            catch (Exception ex)
            {
                if (!cancel.IsCancellationRequested && !IsDisposed)
                {
                    components.Text = "暂时无法检查组件";
                    var cause = ex.GetBaseException();
                    status.Text = cause is PathTooLongException ? Installer.LocationTooLong(target.Text.Trim()).Message : Installer.FailureMessage(ex);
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
            webviewPending = needWebView && plan.Missing.Count == 0;
            bool lowDisk = plan.Missing.Count > 0 && plan.AvailableFreeBytes.HasValue && plan.RequiredBytes > 0
                && plan.AvailableFreeBytes.Value < plan.RequiredBytes;
            if (plan.Missing.Count > 0)
            {
                string remote = String.Join("、", plan.Missing.Where(m => m.DownloadBytes > 0).Select(m => m.Name));
                string local = String.Join("、", plan.Missing.Where(m => m.DownloadBytes == 0).Select(m => m.Name));
                components.Text = remote.Length > 0 ? "需要下载  " + SizeText(plan.DownloadBytes) + "   ·   " + remote : "无需联网下载";
                if (local.Length > 0) components.Text += "\n" + (Program.IsUpgrade ? "本地准备  " : "随包提供  ") + local;
                status.ForeColor = lowDisk ? accentRed : muted;
                if (lowDisk)
                {
                    status.Text = "所选磁盘剩余空间不足（当前可用 " + Installer.FormatSpace(plan.AvailableFreeBytes.Value)
                        + "，准备所选组件预计需要约 " + Installer.FormatSpace(plan.RequiredBytes)
                        + "），请清理空间或点击「" + (Program.IsUpgrade ? "更改位置…" : "选择文件夹…") + "」换选其他磁盘。";
                }
                else
                {
                    status.Text = needWebView ? "本机缺少 Microsoft WebView2。准备完成后会提示安装界面组件。"
                        : (plan.DownloadBytes > 0 ? "从 GitHub 下载的安装包暂存在组件目录。工程和素材存放在数据目录。" : "可以从本地校验并准备全部组件。");
                    if (Program.IsUpgrade)
                        status.Text = "旧版组件：" + Program.UpgradeSource;
                }
                primary.Text = lowDisk ? "磁盘空间不足" : (Program.IsUpgrade ? "升级" : plan.DownloadBytes > 0 ? "下载并准备" : "准备本地组件");
                primary.Enabled = !lowDisk;
                return;
            }
            else if (webviewPending)
            {
                status.ForeColor = muted;
                components.Text = "织形组件已齐全。系统还需要 Microsoft WebView2 才能显示软件界面。";
                status.Text = "点击安装，使用已校验的微软安装程序为此电脑准备界面组件。";
                primary.Text = "安装界面组件";
            }
            else
            {
                status.ForeColor = muted;
                components.Text = "所需组件已就绪";
                status.Text = Program.IsUpgrade ? "旧版仍可从原目录启动。请先保存并关闭旧版，再启动新版。"
                    : "下次双击便携版即可直接打开。";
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
            var install = plan;
            if (!webviewPending && install.Missing.Count == 0)
            {
                try
                {
                    if (Program.IsUpgrade)
                    {
                        switchingUpgrade = true;
                        browse.Enabled = chooseData.Enabled = false;
                        primary.Enabled = false;
                        secondary.Enabled = false;
                        status.Text = "正在打开新版并确认工程库已就绪…";
                        string selectedData = dataTarget.Text;
                        try { await Task.Run(() => Program.CommitUpgrade(install.AppFolder, selectedData)); }
                        finally { switchingUpgrade = false; browse.Enabled = secondary.Enabled = true; chooseData.Enabled = canChooseData; }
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
                                status.Text = migrateSetupData ? "正在复制并校验数据，请稍候…" : "正在确认数据目录…";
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
                            status.Text = "正在启动织形…";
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
                catch (PathTooLongException) { status.Text = "目录太深，请选择离盘符更近的文件夹。"; copyWhitelist.Visible = true; primary.Enabled = true; }
                catch (Exception ex) { status.Text = Installer.FailureMessage(ex); copyWhitelist.Visible = true; primary.Enabled = true; }
                return;
            }
            var stop = new CancellationTokenSource();
            transfer = stop;
            RefreshEngines();
            installingWebView = webviewPending;
            primary.Active = !installingWebView;
            primary.Progress = 0;
            primary.Text = installingWebView ? "正在安装…" : "取消";
            primary.Enabled = !installingWebView;
            browse.Enabled = target.Enabled = false;
            secondary.Enabled = false;
            status.Text = installingWebView ? "正在等待微软界面组件安装完成…" : "正在准备组件…（再次点击主按钮可取消）";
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
                        status.Text = p.Display;
                        if (p.Total > 0)
                        {
                            double frac = Math.Max(0d, Math.Min(1d, (double)p.Completed / p.Total));
                            primary.Progress = frac;
                            primary.Text = "取消 · " + (int)(frac * 100d) + "%";
                        }
                        else { primary.Progress = 0; primary.Text = "取消"; }
                    });
                    await Task.Run(() => installer.Apply(install, watch.Report, stop.Token));
                }
                ready = true;
            }
            catch (OperationCanceledException) { status.Text = "已取消，可以换位置或重新准备。"; }
            catch (Exception ex) { status.Text = Installer.FailureMessage(ex); copyWhitelist.Visible = true; }
            finally
            {
                transfer = null;
                RefreshEngines();
                installingWebView = false;
                stop.Dispose();
                if (!IsDisposed)
                {
                    browse.Enabled = target.Enabled = secondary.Enabled = primary.Enabled = true;
                    primary.Active = false;
                    primary.Progress = ready ? 1d : 0d;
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

        bool switchingUpgrade;

        void OnWizardClosing(object sender, FormClosingEventArgs e)
        {
            if (switchingUpgrade) { e.Cancel = true; return; }
            if (transfer == null) return;
            e.Cancel = true;
            closeWhenStopped = true;
            if (!installingWebView)
            {
                transfer.Cancel();
                status.Text = "正在取消…";
            }
        }
    }
}
