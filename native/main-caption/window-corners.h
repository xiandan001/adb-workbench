#pragma once

#include <windows.h>
#include <commctrl.h>
#include <dwmapi.h>

namespace window_corners {
constexpr UINT_PTR kSubclass = 2;

inline bool IsSquare(HWND window, const RECT& bounds) {
  if (IsZoomed(window)) return true;
  using Arranged = BOOL(WINAPI*)(HWND);
  static const auto arranged = reinterpret_cast<Arranged>(
      GetProcAddress(GetModuleHandleW(L"user32.dll"), "IsWindowArranged"));
  if (arranged && arranged(window)) return true;
  MONITORINFO info{sizeof(MONITORINFO)};
  return GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &info) &&
         bounds.left <= info.rcMonitor.left && bounds.top <= info.rcMonitor.top &&
         bounds.right >= info.rcMonitor.right && bounds.bottom >= info.rcMonitor.bottom;
}

inline void Sync(HWND window) {
  // SetWindowRgn synchronously dispatches WM_WINDOWPOSCHANGED.
  static thread_local bool applying = false;
  if (applying || IsIconic(window)) return;
  RECT bounds{};
  if (!GetWindowRect(window, &bounds)) return;
  const int width = bounds.right - bounds.left, height = bounds.bottom - bounds.top;
  const int radius = MulDiv(8, GetDpiForWindow(window), 96);
  const bool square = !radius || width <= 2 * radius || height <= 2 * radius || IsSquare(window, bounds);
  HRGN existing = CreateRectRgn(0, 0, 0, 0);
  if (!existing) return;
  const int kind = GetWindowRgn(window, existing);
  // GDI excludes the right and bottom endpoints. Use physical window pixels
  // (not rounded Electron DIP bounds) to keep opposing edges symmetric.
  HRGN next = square ? nullptr : CreateRoundRectRgn(0, 0, width + 1, height + 1, 2 * radius, 2 * radius);
  const bool change = square ? kind == COMPLEXREGION : next && (kind == ERROR || !EqualRgn(existing, next));
  DeleteObject(existing);
  if (change) {
    applying = true;
    if (SetWindowRgn(window, next, IsWindowVisible(window))) next = nullptr; // now owned by Windows
    applying = false;
  }
  if (next) DeleteObject(next);
}

inline LRESULT CALLBACK WindowProc(HWND window, UINT msg, WPARAM wp, LPARAM lp, UINT_PTR id, DWORD_PTR) {
  if (msg == WM_NCDESTROY) RemoveWindowSubclass(window, WindowProc, id);
  const LRESULT result = DefSubclassProc(window, msg, wp, lp);
  // Chromium may reset the region while updating its non-client area.
  if (msg == WM_WINDOWPOSCHANGED || msg == WM_DPICHANGED || msg == WM_EXITSIZEMOVE ||
      msg == WM_DISPLAYCHANGE || (msg == WM_SHOWWINDOW && wp)) {
    if (IsWindow(window)) Sync(window);
  }
  return result;
}

inline bool Attach(HWND window) {
  UINT border = 0;
  if (FAILED(DwmGetWindowAttribute(window, DWMWA_VISIBLE_FRAME_BORDER_THICKNESS, &border, sizeof(border)))) return false;
  // Electron's external resize targets are part of the HWND, not the page.
  // A region over the HWND makes those invisible margins opaque. Clipping to
  // the client instead would also clip the left/right/bottom resize targets.
  RECT bounds{}, client{};
  if (!GetWindowRect(window, &bounds) || !GetClientRect(window, &client)) return false;
  if (bounds.right - bounds.left > client.right - client.left ||
      bounds.bottom - bounds.top > client.bottom - client.top) {
    const DWM_WINDOW_CORNER_PREFERENCE preference = DWMWCP_ROUND;
    return SUCCEEDED(DwmSetWindowAttribute(window, DWMWA_WINDOW_CORNER_PREFERENCE,
                                           &preference, sizeof(preference)));
  }
  // Only windows whose client fills the HWND need the explicit corner mask.
  if (!SetWindowSubclass(window, WindowProc, kSubclass, 0)) return false;
  Sync(window);
  return true;
}
}  // namespace window_corners
