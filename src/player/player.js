// Local file player. Loaded before content.js, which then controls the
// <video> element here just like on any web page.
(() => {
  const media = document.getElementById('media');
  const input = document.getElementById('file');
  const drop = document.getElementById('drop');
  const nowPlaying = document.getElementById('nowPlaying');
  let url = null;

  function load(file) {
    if (!file) return;
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(file);
    // settings are remembered per file (by name and size)
    globalThis.KS_PLAYER_KEY = `file:${file.name}:${file.size}`;
    globalThis.KS_PLAYER_TITLE = file.name;
    document.title = `${file.name} \u2013 KeyShift Player`;
    nowPlaying.textContent = file.name;
    nowPlaying.hidden = false;
    media.hidden = false;
    media.classList.toggle('audio-only', file.type.startsWith('audio/'));
    media.src = url;
    media.play().catch(() => {});
  }

  input.addEventListener('change', () => load(input.files[0]));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    load(e.dataTransfer.files[0]);
  });
})();
