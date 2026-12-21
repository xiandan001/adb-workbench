#pragma once

#include <algorithm>
#include <string>
#include <vector>

// Compare driver combinations only. Do not export display paths, monitor IDs,
// the machine registry key, or the per-adapter serial/instance suffix.
inline napi_value DisplaySignature(napi_env env, napi_callback_info) {
  std::vector<std::wstring> adapters;
  for (DWORD index = 0; ; ++index) {
    DISPLAY_DEVICEW adapter{sizeof(DISPLAY_DEVICEW)};
    if (!EnumDisplayDevicesW(nullptr, index, &adapter, 0)) break;
    if (!(adapter.StateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP)) continue;
    constexpr wchar_t prefix[] = L"\\Registry\\Machine\\";
    const wchar_t *vendor = wcsstr(adapter.DeviceID, L"VEN_"), *device = wcsstr(adapter.DeviceID, L"DEV_");
    wchar_t version[64]{};
    DWORD length = sizeof(version);
    if (!vendor || !device || wcslen(vendor) < 8 || wcslen(device) < 8 ||
        _wcsnicmp(adapter.DeviceKey, prefix, wcslen(prefix)) ||
        RegGetValueW(HKEY_LOCAL_MACHINE, adapter.DeviceKey + wcslen(prefix), L"DriverVersion",
                     RRF_RT_REG_SZ, nullptr, version, &length) != ERROR_SUCCESS || !version[0]) {
      adapters.clear();
      break;
    }
    adapters.push_back(std::wstring(vendor + 4, 4) + L":" + std::wstring(device + 4, 4) + L":" + version);
  }
  std::sort(adapters.begin(), adapters.end());
  std::wstring value;
  for (const auto& item : adapters) {
    if (!value.empty()) value += L";";
    value += item;
  }
  napi_value result;
  napi_create_string_utf16(env, reinterpret_cast<const char16_t*>(value.data()), value.size(), &result);
  return result;
}
