#include <node_api.h>
#include <windows.h>
#include <windowsx.h>
#include <commctrl.h>
#include <dwmapi.h>

#include <cmath>
#include <cstring>
#include <new>
#include "resize-cursors.h"
#include "window-corners.h"
#include "display-signature.h"

namespace {
constexpr UINT_PTR kSubclass = 1;
constexpr UINT kStateMessage = WM_APP + 0x617;

enum CaptionVisual : WPARAM { kIdle = 0, kHover = 1, kPressed = 2 };

struct CaptionRect {
  double rightOffset;
  double top;
  double width;
  double height;
};

struct CaptionState {
  CaptionRect rect;
  CaptionVisual visual = kIdle;
  bool capturing = false;
  bool trackingLeave = false;
};

LRESULT CALLBACK CaptionSubclass(HWND window, UINT message, WPARAM wParam, LPARAM lParam,
                                 UINT_PTR id, DWORD_PTR data);

bool CanMaximize(HWND window) {
  const LONG_PTR style = GetWindowLongPtrW(window, GWL_STYLE);
  return (style & WS_MAXIMIZEBOX) && IsWindowVisible(window) && IsWindowEnabled(window) && !IsIconic(window);
}

bool InsideCaption(HWND window, const CaptionRect& rect, POINT point, bool screenPoint) {
  if (!CanMaximize(window)) return false;
  RECT client{};
  if (!GetClientRect(window, &client) || (screenPoint && !ScreenToClient(window, &point))) return false;
  const auto dpi = GetDpiForWindow(window);
  if (!dpi) return false;
  const auto pixels = [dpi](double dip) { return std::lround(dip * dpi / 96.0); };
  const RECT hit{
    client.right - pixels(rect.rightOffset + rect.width), pixels(rect.top),
    client.right - pixels(rect.rightOffset), pixels(rect.top + rect.height)
  };
  return PtInRect(&client, point) && PtInRect(&hit, point);
}

bool IsResizeHit(LRESULT hit) {
  return (hit >= HTLEFT && hit <= HTBOTTOMRIGHT) || hit == HTGROWBOX || hit == HTBORDER;
}

void UpdateVisual(HWND window, CaptionState& state, CaptionVisual visual) {
  if (state.visual != visual) {
    state.visual = visual;
    PostMessageW(window, kStateMessage, visual, 0);
  }
}

void TrackNonClientLeave(HWND window, CaptionState& state) {
  if (!state.trackingLeave) {
    TRACKMOUSEEVENT request{sizeof(request), TME_NONCLIENT | TME_LEAVE, window, 0};
    state.trackingLeave = TrackMouseEvent(&request) != FALSE;
  }
}

void CancelPress(HWND window, CaptionState& state) {
  const bool wasCapturing = state.capturing;
  state.capturing = false;
  UpdateVisual(window, state, kIdle);
  if (wasCapturing && GetCapture() == window) ReleaseCapture();
}

bool Detach(HWND window, CaptionState* state, bool destroyed) {
  if (!RemoveWindowSubclass(window, CaptionSubclass, kSubclass)) return false;
  const bool wasCapturing = state->capturing;
  if (!destroyed) UpdateVisual(window, *state, kIdle);
  delete state;
  if (wasCapturing && GetCapture() == window) ReleaseCapture();
  return true;
}

LRESULT ForwardHover(HWND window, UINT message, WPARAM wParam, LPARAM lParam) {
  LRESULT result = 0;
  if (DwmDefWindowProc(window, message, wParam, lParam, &result)) return result;
  return DefSubclassProc(window, message, wParam, lParam);
}

LRESULT CALLBACK CaptionSubclass(HWND window, UINT message, WPARAM wParam, LPARAM lParam,
                                 UINT_PTR, DWORD_PTR data) {
  auto& state = *reinterpret_cast<CaptionState*>(data);
  const POINT point{GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam)};
  switch (message) {
    case WM_NCHITTEST: {
      const bool owned = InsideCaption(window, state.rect, point, true);
      const LRESULT original = DefSubclassProc(window, message, wParam, lParam);
      if (owned && !IsResizeHit(original) && original != HTTRANSPARENT && original != HTERROR) return HTMAXBUTTON;
      return original;
    }
    case WM_NCMOUSEMOVE: {
      const bool hovered = wParam == HTMAXBUTTON && InsideCaption(window, state.rect, point, true);
      if (hovered) TrackNonClientLeave(window, state);
      UpdateVisual(window, state, hovered ? (state.capturing ? kPressed : kHover) : kIdle);
      if (hovered) return ForwardHover(window, message, wParam, lParam);
      break;
    }
    case WM_NCMOUSELEAVE:
      state.trackingLeave = false;
      if (!state.capturing) UpdateVisual(window, state, kIdle);
      return ForwardHover(window, message, wParam, lParam);
    case WM_NCLBUTTONDOWN:
    case WM_NCLBUTTONDBLCLK:
      if (wParam == HTMAXBUTTON && InsideCaption(window, state.rect, point, true)) {
        SetCapture(window);
        state.capturing = GetCapture() == window;
        if (!state.capturing) break;
        UpdateVisual(window, state, kPressed);
        return 0;
      }
      break;
    case WM_MOUSEMOVE:
      if (state.capturing) {
        UpdateVisual(window, state, InsideCaption(window, state.rect, point, false) ? kPressed : kIdle);
        return 0;
      }
      UpdateVisual(window, state, kIdle);
      break;
    case WM_LBUTTONUP:
    case WM_NCLBUTTONUP:
      if (state.capturing) {
        const bool activate = InsideCaption(window, state.rect, point, message == WM_NCLBUTTONUP);
        // The button is custom-rendered, so own the press lifetime; let the
        // native system command handle the actual window state transition.
        CancelPress(window, state);
        if (activate) PostMessageW(window, WM_SYSCOMMAND, IsZoomed(window) ? SC_RESTORE : SC_MAXIMIZE, 0);
        return 0;
      }
      break;
    case WM_CAPTURECHANGED:
      if (state.capturing) {
        state.capturing = false;
        UpdateVisual(window, state, kIdle);
      }
      break;
    case WM_CANCELMODE:
    case WM_DPICHANGED:
      CancelPress(window, state);
      break;
    case WM_ACTIVATE:
      if (LOWORD(wParam) == WA_INACTIVE) CancelPress(window, state);
      break;
    case WM_SHOWWINDOW:
    case WM_ENABLE:
      if (!wParam) CancelPress(window, state);
      break;
    case WM_SIZE:
      if (wParam == SIZE_MINIMIZED) CancelPress(window, state);
      break;
    case WM_NCDESTROY:
      Detach(window, &state, true);
      break;
    default:
      break;
  }
  return DefSubclassProc(window, message, wParam, lParam);
}

HWND ReadWindow(napi_env env, napi_value value) {
  void* bytes = nullptr;
  size_t length = 0;
  if (napi_get_buffer_info(env, value, &bytes, &length) != napi_ok || length != sizeof(HWND)) return nullptr;
  HWND window = nullptr;
  std::memcpy(&window, bytes, sizeof(window));
  DWORD pid = 0;
  return window && GetWindowThreadProcessId(window, &pid) == GetCurrentThreadId() &&
         pid == GetCurrentProcessId() && GetAncestor(window, GA_ROOT) == window ? window : nullptr;
}

bool ReadDip(napi_env env, napi_value value, bool nonzero, double& result) {
  return napi_get_value_double(env, value, &result) == napi_ok && std::isfinite(result) &&
         result >= (nonzero ? 1.0 : 0.0) && result <= 8192.0;
}

napi_value Boolean(napi_env env, bool result) {
  napi_value value;
  napi_get_boolean(env, result, &value);
  return value;
}

napi_value InstallWindowCorners(napi_env env, napi_callback_info info) {
  napi_value args[2];
  size_t count = 2;
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 1) return Boolean(env, false);
  const HWND window = ReadWindow(env, args[0]);
  return Boolean(env, window && window_corners::Attach(window));
}

napi_value SetFrameTone(napi_env env, napi_callback_info info) {
  napi_value args[3];
  size_t count = 3;
  bool dark = false;
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 2 ||
      napi_get_value_bool(env, args[1], &dark) != napi_ok) return Boolean(env, false);
  const HWND window = ReadWindow(env, args[0]);
  if (!window) return Boolean(env, false);
  HIGHCONTRASTW contrast{sizeof(HIGHCONTRASTW)};
  const bool custom = SystemParametersInfoW(SPI_GETHIGHCONTRAST, sizeof(contrast), &contrast, 0) &&
                      !(contrast.dwFlags & HCF_HIGHCONTRASTON);
  const COLORREF color = custom ? (dark ? RGB(62, 65, 69) : RGB(201, 207, 216)) : DWMWA_COLOR_DEFAULT;
  return Boolean(env, SUCCEEDED(DwmSetWindowAttribute(window, DWMWA_BORDER_COLOR, &color, sizeof(color))));
}

napi_value SetResizeCursor(napi_env env, napi_callback_info info) {
  napi_value args[10];
  size_t count = 10;
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok ||
      (count != 3 && count != 6 && count != 9))
    return Boolean(env, false);
  const HWND window = ReadWindow(env, args[0]);
  if (!window) return Boolean(env, false);
  napi_valuetype first, second;
  if (napi_typeof(env, args[1], &first) != napi_ok || napi_typeof(env, args[2], &second) != napi_ok)
    return Boolean(env, false);
  const bool clear = count == 3 && first == napi_null && second == napi_null;
  double start = 0, end = 0;
  const auto integer = [&](size_t index, int max, double& out) {
    return napi_get_value_double(env, args[index], &out) == napi_ok && out >= 0 && out <= max && std::floor(out) == out;
  };
  if (!clear && (!integer(1, 0xffffff, start) || !integer(2, 0xffffff, end))) return Boolean(env, false);
  const auto readImage = [&](size_t index, resize_cursors::CursorImage& image) {
    void* pixels = nullptr;
    size_t length = 0;
    double x, y;
    if (napi_get_buffer_info(env, args[index], &pixels, &length) != napi_ok || !pixels ||
        length != sizeof(image.pixels) || !integer(index + 1, resize_cursors::kDip - 1, x) ||
        !integer(index + 2, resize_cursors::kDip - 1, y)) return false;
    std::memcpy(image.pixels, pixels, length);
    image.tip = {static_cast<LONG>(x), static_cast<LONG>(y)};
    return true;
  };
  resize_cursors::CursorImage hand, pointer;
  if ((count >= 6 && !readImage(3, hand)) || (count == 9 && !readImage(6, pointer))) return Boolean(env, false);
  return Boolean(env, resize_cursors::Configure(window, static_cast<DWORD>(start), static_cast<DWORD>(end),
      count >= 6 ? &hand : nullptr, count == 9 ? &pointer : nullptr, clear));
}

napi_value SetMaximizeRect(napi_env env, napi_callback_info info) {
  napi_value args[6];
  size_t count = 6;
  CaptionRect rect{};
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 5) return Boolean(env, false);
  const HWND window = ReadWindow(env, args[0]);
  if (!window || !ReadDip(env, args[1], false, rect.rightOffset) || !ReadDip(env, args[2], false, rect.top) ||
      !ReadDip(env, args[3], true, rect.width) || !ReadDip(env, args[4], true, rect.height)) return Boolean(env, false);
  DWORD_PTR data = 0;
  if (GetWindowSubclass(window, CaptionSubclass, kSubclass, &data)) {
    auto& state = *reinterpret_cast<CaptionState*>(data);
    state.rect = rect;
    return Boolean(env, true);
  }
  auto* state = new (std::nothrow) CaptionState{rect};
  if (!state) return Boolean(env, false);
  const bool installed = SetWindowSubclass(window, CaptionSubclass, kSubclass, reinterpret_cast<DWORD_PTR>(state)) != FALSE;
  if (!installed) delete state;
  return Boolean(env, installed);
}

napi_value ClearMaximizeRect(napi_env env, napi_callback_info info) {
  napi_value args[2];
  size_t count = 2;
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 1) return Boolean(env, false);
  const HWND window = ReadWindow(env, args[0]);
  if (!window) return Boolean(env, false);
  DWORD_PTR data = 0;
  if (!GetWindowSubclass(window, CaptionSubclass, kSubclass, &data)) return Boolean(env, true);
  return Boolean(env, Detach(window, reinterpret_cast<CaptionState*>(data), false));
}
}  // namespace

NAPI_MODULE_INIT() {
  napi_value message;
  napi_create_uint32(env, kStateMessage, &message);
  const napi_property_descriptor properties[]{
    {"displaySignature", nullptr, DisplaySignature, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"installWindowCorners", nullptr, InstallWindowCorners, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"setFrameTone", nullptr, SetFrameTone, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"setResizeCursor", nullptr, SetResizeCursor, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"setMaximizeRect", nullptr, SetMaximizeRect, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"clearMaximizeRect", nullptr, ClearMaximizeRect, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"stateMessage", nullptr, nullptr, nullptr, nullptr, message, napi_default, nullptr}
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties);
  return exports;
}
