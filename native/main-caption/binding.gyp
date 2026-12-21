{
  'targets': [
    {
      'target_name': 'veylo-main-caption',
      'sources': ['main-caption.cpp'],
      'libraries': ['Comctl32.lib', 'Dwmapi.lib', 'User32.lib', 'Gdi32.lib', 'Advapi32.lib'],
      'defines': ['NAPI_VERSION=8', 'WIN32_LEAN_AND_MEAN', 'NOMINMAX', '_WIN32_WINNT=0x0A00'],
      'win_delay_load_hook': 'true',
      'msvs_settings': {
        'VCCLCompilerTool': {
          'AdditionalOptions': ['/utf-8', '/std:c++17'],
          'RuntimeLibrary': 0
        },
        'VCLinkerTool': { 'GenerateDebugInformation': 'false' }
      }
    }
  ]
}
