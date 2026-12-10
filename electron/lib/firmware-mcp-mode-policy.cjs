'use strict';

const unattendedModes = new Map([
  ['rk', ['upgrade']],
  ['mtk', ['download-only', 'firmware-upgrade', 'format-all-download']],
]);

function isMcpDataEraseMode(platform, mode) {
  return platform === 'mtk' && mode === 'format-all-download';
}

function isUnattendedMcpMode(platform, mode) {
  return unattendedModes.get(platform)?.includes(mode) === true;
}

function describeMcpModeScope(platform, desktopProfileModes) {
  const enabled = desktopProfileModes.filter(mode => isUnattendedMcpMode(platform, mode));
  return {
    desktopProfileModes,
    unattendedMcpModes: enabled,
    modeRestrictions: enabled.filter(mode => isMcpDataEraseMode(platform, mode)).map(mode => ({
      mode, reason: 'requires-explicit-data-erase-approval', erasesData: true,
      profileFlag: 'allowDataErase', requestFlag: 'confirmDataErase',
    })),
  };
}

module.exports = { isUnattendedMcpMode, isMcpDataEraseMode, describeMcpModeScope };
