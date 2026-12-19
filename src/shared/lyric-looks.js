// Fonts, animations and quick looks for the lyrics overlay. A plain script
// (not a module) so both the page side (content scripts) and the side panel
// can load it.

(() => {
  const FONTS = [
    { name: 'Metal Mania', file: 'fonts/MetalMania-Regular.ttf' },
    { name: 'New Rocker', file: 'fonts/NewRocker-Regular.ttf' },
    { name: 'UnifrakturMaguntia', label: 'Blackletter', file: 'fonts/UnifrakturMaguntia-Book.ttf' },
    { name: 'Pirata One', file: 'fonts/PirataOne-Regular.ttf' },
    { name: 'Grenze Gotisch', file: 'fonts/GrenzeGotisch-Variable.ttf', weight: 700, variable: true },
    { name: 'Nosifer', file: 'fonts/Nosifer-Regular.ttf' },
    { name: 'Eater', file: 'fonts/Eater-Regular.ttf' },
    { name: 'Germania One', file: 'fonts/GermaniaOne-Regular.ttf' },
    { name: 'Cinzel', file: 'fonts/Cinzel-Variable.ttf', weight: 700, variable: true },
    { name: 'Black Ops One', file: 'fonts/BlackOpsOne-Regular.ttf' },
    { name: 'Bebas Neue', file: 'fonts/BebasNeue-Regular.ttf' },
    { name: 'Oswald', file: 'fonts/Oswald-Variable.ttf', weight: 600, variable: true },
  ];

  const ANIMS = [
    ['slam', 'Slam'],
    ['glitch', 'Glitch'],
    ['burn', 'Burn in'],
    ['shatter', 'Shatter'],
    ['words', 'Word punch'],
    ['type', 'Typewriter'],
    ['fade', 'Fade'],
    ['none', 'None'],
  ];

  const DEFAULT_STYLE = {
    show: true,
    font: 'Metal Mania',
    anim: 'slam',
    size: 7, // % of the video's height
    position: 'middle', // top | middle | bottom
    color: '#f1e9dc',
    glowColor: '#ff2a1a',
    glow: 0.6, // 0 to 1.5
    outline: true,
    caps: true,
    chrome: false, // metal gradient fill
    shake: true, // the picture of the words shakes when a line slams in
    showNext: false,
    dim: 0, // darken the video behind the lyrics, %
    styleVersion: 2,
  };

  // One click sets several options at once.
  const LOOKS = [
    { name: 'Metal', set: { font: 'Metal Mania', anim: 'slam', color: '#f1e9dc', glowColor: '#ff2a1a', glow: 0.6, outline: true, caps: true, chrome: false } },
    { name: 'Chrome', set: { font: 'New Rocker', anim: 'slam', color: '#f1e9dc', glowColor: '#ff2a1a', glow: 0.8, outline: true, caps: true, chrome: true } },
    { name: 'Gothic', set: { font: 'UnifrakturMaguntia', anim: 'burn', color: '#efe6d2', glowColor: '#ff7a1a', glow: 0.7, outline: true, caps: false, chrome: false } },
    { name: 'Horror', set: { font: 'Nosifer', anim: 'glitch', color: '#e8ffe0', glowColor: '#39ff14', glow: 0.8, outline: true, caps: true, chrome: false } },
    { name: 'Poster', set: { font: 'Bebas Neue', anim: 'words', color: '#ffffff', glowColor: '#000000', glow: 0.4, outline: false, caps: true, chrome: false } },
    { name: 'Karaoke', set: { font: 'Black Ops One', anim: 'fade', color: '#ffe14d', glowColor: '#000000', glow: 0.3, outline: true, caps: false, chrome: false } },
    { name: 'Clean', set: { font: 'Oswald', anim: 'fade', color: '#ffffff', glowColor: '#000000', glow: 0.5, outline: false, caps: false, chrome: false } },
  ];

  globalThis.SloMoLooks = { FONTS, ANIMS, DEFAULT_STYLE, LOOKS };
})();
