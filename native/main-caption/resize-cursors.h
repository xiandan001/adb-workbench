#pragma once

#include <windows.h>
#include <windowsx.h>
#include <commctrl.h>
#include <algorithm>
#include <cmath>
#include <cstring>
#include <new>

namespace resize_cursors {
constexpr UINT_PTR kSubclass = 3;
constexpr int kDip = 22, kSource = 2 * kDip;
constexpr size_t kImageBytes = kSource * kSource * 4;
enum Shape { Horizontal, Vertical, DownRight, UpRight, Hand, Pointer, Count };

struct CursorImage {
  POINT tip{-1, -1};
  BYTE pixels[kImageBytes];
};

struct State {
  DWORD start, end;
  CursorImage hand, pointer;
  HCURSOR cache[Count]{};
  bool highContrast = false;

  void Reset() {
    for (auto& cursor : cache) {
      if (!cursor) continue;
      if (GetCursor() == cursor) SetCursor(LoadCursorW(nullptr, MAKEINTRESOURCEW(32512)));
      DestroyCursor(cursor);
      cursor = nullptr;
    }
  }
  ~State() { Reset(); }

  void CheckContrast() {
    HIGHCONTRASTW hc{sizeof(hc)};
    highContrast = !SystemParametersInfoW(SPI_GETHIGHCONTRAST, sizeof(hc), &hc, 0) ||
                   (hc.dwFlags & HCF_HIGHCONTRASTON);
    if (highContrast) Reset();
  }
};

// Rasterize one double arrow in local DIP coordinates. The signed distances
// to its stem and two heads also give the antialiased inner and outer strokes.
inline DWORD Arrow(const State& state, Shape shape, double x, double y, double scale) {
  constexpr double diagonal = 0.70710678;
  const double u = shape == Horizontal ? x : shape == Vertical ? y :
                   (shape == DownRight ? x + y : x - y) * diagonal;
  const double v = shape == Horizontal ? y : shape == Vertical ? x :
                   (shape == DownRight ? x - y : x + y) * diagonal;
  const double stem = std::max(std::abs(u) - 4., std::abs(v) - 1.);
  const double head = std::max(3.5 - std::abs(u), (std::abs(u) + std::abs(v) - 8.4) * diagonal);
  const double d = std::min(stem, head);
  const auto coverage = [=](double width) { return std::clamp(.5 + (width - d) * scale, 0., 1.); };
  const double edge = coverage(1.65), ink = coverage(.9), fill = coverage(0);
  const double t = std::clamp(.5 + u / 17., 0., 1.);
  DWORD pixel = static_cast<DWORD>(255 * edge + .5) << 24;
  for (int shift : {0, 8, 16}) {
    const auto channel = [=](DWORD rgb) { return (rgb >> shift) & 255; };
    const double color = channel(state.start) * (1 - t) + channel(state.end) * t;
    const double value = 255 * (edge - ink) + channel(0x172334) * (ink - fill) + color * fill;
    pixel |= static_cast<DWORD>(value + .5) << shift;
  }
  return pixel;
}

// Both caption cursors use the renderer's fixed 2x premultiplied BGRA art.
inline DWORD ImagePixel(const CursorImage& image, int x, int y, int size) {
  const auto source = [=](int i) { return std::clamp((i + .5) * kSource / size - .5, 0., kSource - 1.); };
  const double u = source(x), v = source(y);
  const int left = static_cast<int>(u), top = static_cast<int>(v);
  const double dx = u - left, dy = v - top;
  DWORD pixel = 0;
  for (int c = 0; c < 4; ++c) {
    const auto row = [&](int j) {
      const auto* p = image.pixels + j * kSource * 4 + c;
      return p[left * 4] * (1 - dx) + p[std::min(left + 1, kSource - 1) * 4] * dx;
    };
    pixel |= static_cast<DWORD>(row(top) * (1 - dy) + row(std::min(top + 1, kSource - 1)) * dy + .5) << (8 * c);
  }
  return pixel;
}

inline HCURSOR Create(const State& state, Shape shape, int dpi) {
  const int size = MulDiv(kDip, dpi, 96);
  if (size < 1 || size > 128) return nullptr;
  BITMAPINFO bmi{};
  bmi.bmiHeader = {sizeof(BITMAPINFOHEADER), size, -size, 1, 32, BI_RGB};
  void* bits = nullptr;
  HBITMAP color = CreateDIBSection(nullptr, &bmi, DIB_RGB_COLORS, &bits, nullptr, 0);
  if (!color) return nullptr;
  const auto scale = static_cast<double>(size) / kDip;
  const auto* image = shape == Hand ? &state.hand : shape == Pointer ? &state.pointer : nullptr;
  auto* dest = static_cast<DWORD*>(bits);
  for (int y = 0; y < size; ++y) {
    for (int x = 0; x < size; ++x) {
      *dest++ = image ? ImagePixel(*image, x, y, size)
          : Arrow(state, shape, (x + .5) / scale - kDip / 2, (y + .5) / scale - kDip / 2, scale);
    }
  }
  constexpr BYTE emptyMask[128 * 128 / 8]{};
  HBITMAP mask = CreateBitmap(size, size, 1, 1, emptyMask);
  const POINT tip = image ? image->tip : POINT{kDip / 2, kDip / 2};
  const auto hotspot = [dpi](LONG dip) -> DWORD { return MulDiv(dip, dpi, 96); };
  ICONINFO icon{FALSE, hotspot(tip.x), hotspot(tip.y), mask, color};
  HCURSOR cursor = mask ? CreateIconIndirect(&icon) : nullptr;
  if (mask) DeleteObject(mask);
  DeleteObject(color);
  return cursor;
}

inline bool CaptionButton(int hit) {
  return hit == HTMINBUTTON || hit == HTMAXBUTTON || hit == HTCLOSE;
}

inline bool CaptionArea(int hit) {
  return hit == HTCAPTION || hit == HTSYSMENU || hit == HTBORDER;
}

inline bool Show(HWND window, State& state, int hit) {
  Shape shape;
  if (hit >= HTLEFT && hit <= HTBOTTOMRIGHT) {
    if (IsZoomed(window) || !(GetWindowLongPtrW(window, GWL_STYLE) & WS_THICKFRAME)) return false;
    RECT r{};
    MONITORINFO monitor{sizeof(monitor)};
    if (GetWindowRect(window, &r) && GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &monitor) &&
        EqualRect(&r, &monitor.rcMonitor)) return false;
    static constexpr Shape edges[]{Horizontal, Horizontal, Vertical, DownRight, UpRight, Vertical, UpRight, DownRight};
    shape = edges[hit - HTLEFT];
  } else if (CaptionButton(hit) && state.hand.tip.x >= 0) {
    shape = Hand;
  } else if (CaptionArea(hit) && state.pointer.tip.x >= 0) {
    shape = Pointer;
  } else return false;
  if (state.highContrast || !IsWindowEnabled(window) || IsIconic(window)) return false;
  auto& cursor = state.cache[shape];
  if (!cursor) cursor = Create(state, shape, GetDpiForWindow(window));
  if (!cursor) return false;
  if (GetCursor() != cursor) SetCursor(cursor);
  return true;
}

inline LRESULT CALLBACK WindowProc(HWND, UINT, WPARAM, LPARAM, UINT_PTR, DWORD_PTR);

// In a hidden-title-bar BrowserWindow the renderer HWND also covers the
// caption and sizing border. Windows can deliver frame messages to it directly.
// Only the top-level HWND owns the image cache; children never retain a pointer.
inline BOOL CALLBACK TrackRenderer(HWND child, LPARAM enable) {
  if (GetWindowThreadProcessId(child, nullptr) != GetCurrentThreadId()) return TRUE;
  wchar_t name[64]{};
  if (GetClassNameW(child, name, 64) && lstrcmpW(name, L"Chrome_RenderWidgetHostHWND") == 0) {
    if (enable) SetWindowSubclass(child, WindowProc, kSubclass, 0);
    else RemoveWindowSubclass(child, WindowProc, kSubclass);
  }
  return TRUE;
}

inline bool ShowFrame(HWND window, int hit) {
  if (!CaptionButton(hit) && !CaptionArea(hit) && (hit < HTLEFT || hit > HTBOTTOMRIGHT)) return false;
  HWND root = GetAncestor(window, GA_ROOT);
  DWORD_PTR data = 0;
  return root && GetWindowSubclass(root, WindowProc, kSubclass, &data) && data &&
         Show(root, *reinterpret_cast<State*>(data), hit);
}

// A caption press can run the native move loop before returning. Never
// restore the old arrow over a different window, a button or an editor.
inline void RestoreCaption(HWND window, LPARAM position, bool client) {
  const HWND root = GetAncestor(window, GA_ROOT);
  if (!root) return;
  POINT point{};
  if (GetCursorPos(&point)) {
    if (GetAncestor(WindowFromPoint(point), GA_ROOT) != root) return;
  } else {
    point = {GET_X_LPARAM(position), GET_Y_LPARAM(position)};
    if (client && !ClientToScreen(window, &point)) return;
  }
  const auto hit = SendMessageW(root, WM_NCHITTEST, 0, MAKELPARAM(point.x, point.y));
  if (hit == HTCAPTION) ShowFrame(root, HTCAPTION);
}

inline LRESULT CALLBACK WindowProc(HWND window, UINT msg, WPARAM wp, LPARAM lp, UINT_PTR id, DWORD_PTR data) {
  auto* state = reinterpret_cast<State*>(data);
  if (msg == WM_SETCURSOR && reinterpret_cast<HWND>(wp) == window && ShowFrame(window, LOWORD(lp))) return TRUE;
  const bool captionMove = msg == WM_SYSCOMMAND && wp == (SC_MOVE | HTCAPTION);
  if (captionMove) ShowFrame(window, HTCAPTION);
  if (state) {
    if (msg == WM_PARENTNOTIFY && LOWORD(wp) == WM_CREATE) TrackRenderer(reinterpret_cast<HWND>(lp), TRUE);
    if (msg == WM_SIZING && wp >= WMSZ_LEFT && wp <= WMSZ_BOTTOMRIGHT) {
      // WMSZ_* and HT* enumerate the eight directions in the same order.
      Show(window, *state, HTLEFT + static_cast<int>(wp) - WMSZ_LEFT);
    }
    if (msg == WM_DPICHANGED) state->Reset();
    if (msg == WM_SETTINGCHANGE || msg == WM_THEMECHANGED) state->CheckContrast();
  }
  if (msg == WM_NCDESTROY) {
    RemoveWindowSubclass(window, WindowProc, id);
    delete state;
  }
  const LRESULT result = DefSubclassProc(window, msg, wp, lp);
  // Chromium can reset the cursor during non-client move/hover, even after
  // WM_SETCURSOR. Keep its snap/drag handling and restore only the frame shape.
  if (msg == WM_NCMOUSEMOVE || msg == WM_NCMOUSEHOVER) ShowFrame(window, static_cast<int>(wp));
  const bool captionPress = wp == HTCAPTION &&
      (msg == WM_NCLBUTTONDOWN || msg == WM_NCLBUTTONUP || msg == WM_NCLBUTTONDBLCLK);
  if (captionMove || captionPress) {
    RestoreCaption(window, lp, false);
  } else if (msg == WM_MOUSEMOVE && HIWORD(lp) < MulDiv(32, GetDpiForWindow(window), 96) &&
             GetCursor() == LoadCursorW(nullptr, MAKEINTRESOURCEW(32512))) {
    // Chromium can send client motion in the 32-DIP title strip during
    // capture and immediately after release. Only repair an actual caption.
    RestoreCaption(window, lp, true);
  }
  return result;
}

inline bool Configure(HWND window, DWORD start, DWORD end, const CursorImage* hand,
                      const CursorImage* pointer, bool clear) {
  DWORD_PTR data = 0;
  GetWindowSubclass(window, WindowProc, kSubclass, &data);
  auto* state = reinterpret_cast<State*>(data);
  if (clear) {
    if (state && !RemoveWindowSubclass(window, WindowProc, kSubclass)) return false;
    if (state) EnumChildWindows(window, TrackRenderer, FALSE);
    delete state;
    return true;
  }
  if (!state) {
    state = new (std::nothrow) State{};
    if (!state) return false;
    if (!SetWindowSubclass(window, WindowProc, kSubclass, reinterpret_cast<DWORD_PTR>(state))) {
      delete state;
      return false;
    }
  }
  state->Reset();
  state->start = start;
  state->end = end;
  if (hand) state->hand = *hand;
  else state->hand.tip = {-1, -1};
  if (pointer) state->pointer = *pointer;
  else state->pointer.tip = {-1, -1};
  state->CheckContrast();
  EnumChildWindows(window, TrackRenderer, TRUE);
  return true;
}
}  // namespace resize_cursors
