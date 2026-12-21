import { tr } from '../shared/i18n.js';
// 主题配置（6 套内置主题 + 字段说明）
// 每套主题包含：name/preview/primary/card/header/button{textMuted/input/terminal 等

const themes = {
  default: {
    get name() { return tr("简约默认"); },
    preview: 'bg-slate-50 border-slate-200',
    primary: 'emerald',
    card: 'bg-white border-slate-200',
    header: 'bg-white border-b border-slate-200',
    button: {
      primary: 'bg-emerald-500 hover:bg-emerald-600 text-white wb-btn wb-primary',
      secondary: 'bg-slate-100 hover:bg-slate-200 text-slate-700 wb-btn',
      outline: 'border border-slate-200 hover:border-emerald-400 text-slate-700 wb-btn wb-outline'
    },
    text: 'text-slate-700',
    textMuted: 'text-slate-500',
    input: 'border-slate-200 bg-white wb-field',
      terminal: {
        bg: 'bg-[#202124]',
        output: 'bg-[#0D0E10]',
        text: 'text-[#E8EAED]',
        accent: 'text-emerald-400'
      }
  },
  cute: {
    get name() { return tr("可爱甜心"); },
    preview: 'bg-[#fdf6fa] border-[#ecd5df]',
    primary: 'pink',
    card: 'bg-white border-[#ecd5df]',
    header: 'bg-[#ffeff4] border-b border-[#ecd5df]',
    button: {
      primary: 'bg-[#b03267] hover:bg-[#922651] text-white wb-palette-action wb-btn wb-primary',
      secondary: 'bg-[#ffeff4] hover:bg-[#f9dce7] text-[#942753] border border-[#ecd5df] wb-palette-action wb-btn',
      outline: 'border border-[#ecd5df] hover:border-[#b03267] hover:bg-[#ffeff4] text-[#942753] wb-palette-action wb-btn wb-outline'
    },
    text: 'text-[#412936]',
    textMuted: 'text-[#725464]',
    input: 'border-[#ecd5df] bg-[#fff9fb] text-[#412936] placeholder:text-[#725464] wb-field',
    terminal: {
      bg: 'bg-[#341f30]',
      output: 'bg-black/25',
      text: 'text-[#f1f5f9]',
      accent: 'text-[#ffadd1]'
    }
  },
  ocean: {
    get name() { return tr("清新海洋"); },
    preview: 'bg-[#f3f8fc] border-[#cfdfea]',
    primary: 'blue',
    card: 'bg-white border-[#cfdfea]',
    header: 'bg-[#eaf5ff] border-b border-[#cfdfea]',
    button: {
      primary: 'bg-[#11689c] hover:bg-[#0b537f] text-white wb-palette-action wb-btn wb-primary',
      secondary: 'bg-[#eaf5ff] hover:bg-[#d6ebfa] text-[#135681] border border-[#cfdfea] wb-palette-action wb-btn',
      outline: 'border border-[#cfdfea] hover:border-[#11689c] hover:bg-[#eaf5ff] text-[#135681] wb-palette-action wb-btn wb-outline'
    },
    text: 'text-[#1d344b]',
    textMuted: 'text-[#49637a]',
    input: 'border-[#cfdfea] bg-[#f8fcff] text-[#1d344b] placeholder:text-[#49637a] wb-field',
    terminal: {
      bg: 'bg-[#13293b]',
      output: 'bg-black/25',
      text: 'text-[#f1f5f9]',
      accent: 'text-[#85daf7]'
    }
  },
  forest: {
    get name() { return tr("自然森林"); },
    preview: 'bg-[#f3f9f5] border-[#cee2d7]',
    primary: 'green',
    card: 'bg-white border-[#cee2d7]',
    header: 'bg-[#e9f6ee] border-b border-[#cee2d7]',
    button: {
      primary: 'bg-[#216f50] hover:bg-[#16573f] text-white wb-palette-action wb-btn wb-primary',
      secondary: 'bg-[#e9f6ee] hover:bg-[#d3ebde] text-[#19583e] border border-[#cee2d7] wb-palette-action wb-btn',
      outline: 'border border-[#cee2d7] hover:border-[#216f50] hover:bg-[#e9f6ee] text-[#19583e] wb-palette-action wb-btn wb-outline'
    },
    text: 'text-[#203d32]',
    textMuted: 'text-[#496659]',
    input: 'border-[#cee2d7] bg-[#f8fcf9] text-[#203d32] placeholder:text-[#496659] wb-field',
    terminal: {
      bg: 'bg-[#152e28]',
      output: 'bg-black/25',
      text: 'text-[#f1f5f9]',
      accent: 'text-[#91e2bb]'
    }
  },
  graphite: {
    get name() { return tr('中性深色'); },
    isDark: true,
    preview: 'bg-[#212121] border-[#3a3a3a]',
    primary: 'emerald',
    card: 'bg-[#212121] border-[#3a3a3a]',
    header: 'bg-[#212121] border-b border-[#3a3a3a]',
    button: {
      primary: 'bg-[#00ba83] hover:bg-[#11cf98] text-[#0b1511] wb-btn wb-primary',
      secondary: 'bg-[#2c2c2c] hover:bg-[#343434] text-[#e5e5e5] border border-[#454545] wb-btn',
      outline: 'border border-[#454545] hover:border-[#00ba83] text-[#e5e5e5] wb-btn wb-outline'
    },
    text: 'text-[#e5e5e5]',
    textMuted: 'text-[#a3a3a3]',
    input: 'border-[#454545] bg-[#242424] text-[#e5e5e5] placeholder-[#8b8b8b] wb-field',
    terminal: { bg: 'bg-[#181818]', output: 'bg-[#121212]', text: 'text-[#e5e5e5]', accent: 'text-emerald-400' }
  },
  sunset: {
    get name() { return tr("落日余晖"); },
    preview: 'bg-[#fcf7f2] border-[#ead8c8]',
    primary: 'orange',
    card: 'bg-white border-[#ead8c8]',
    header: 'bg-[#fff1e5] border-b border-[#ead8c8]',
    button: {
      primary: 'bg-[#a9471b] hover:bg-[#883612] text-white wb-palette-action wb-btn wb-primary',
      secondary: 'bg-[#fff1e5] hover:bg-[#fce2cd] text-[#8e3c18] border border-[#ead8c8] wb-palette-action wb-btn',
      outline: 'border border-[#ead8c8] hover:border-[#a9471b] hover:bg-[#fff1e5] text-[#8e3c18] wb-palette-action wb-btn wb-outline'
    },
    text: 'text-[#473126]',
    textMuted: 'text-[#785846]',
    input: 'border-[#ead8c8] bg-[#fffbf7] text-[#473126] placeholder:text-[#785846] wb-field',
    terminal: {
      bg: 'bg-[#36261f]',
      output: 'bg-black/25',
      text: 'text-[#f1f5f9]',
      accent: 'text-[#ffc585]'
    }
  }
};

export default themes;
