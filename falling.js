// Little Merlions (Singapore) and brown bears (Finland) falling behind the page.
// Decoration only: hidden from screen readers and off for people who ask for less motion.
(() => {
  const COLOURS = { o: '#43506b', w: '#fffaf0', m: '#d9973a', g: '#f2c46b', c: '#a9c6e0', s: '#dbe9f5', t: '#4db2ea', k: '#22283a', r: '#d9626a', d: '#4a2c1a', b: '#96603a', l: '#e6c39c' };
  const MERLION = [
    '....oooooooooo........',
    '..oommgmmmmgmmoo......',
    '.ommgmmggggmmgmmo.....',
    '.omgmwwwwwwwwmgmo.....',
    'ommmwwwwwwwwwwmmmo....',
    'omgwwkkwwwwkkwwgmo....',
    'ommwwkkwwwwkkwwmmo....',
    'omgwwwwwkkwwwwwgmo....',
    'ommmwwwwkkwwwwmmmo....',
    '.omgmwwkttkwwmgmo.....',
    '.ommgmwwttwwmgmmo.....',
    '..oommmgttgmmmoo......',
    '...oosscttcssoo...oo..',
    '...ocsscttcsscoo.occo.',
    '...osccsttsccscooccco.',
    '...ocsscttcsscscocco..',
    '....osccttccscsccso...',
    '....ocssttsscscscsco..',
    '.....ooottoooooooocco.',
    '......tttttt......oo..'
  ];
  const BEAR = [
    '..ddd......ddd..',
    '.dbbbd....dbbbd.',
    '.dblbbddddbblbd.',
    '.dbbbbbbbbbbbbd.',
    '..dbbbbbbbbbbd..',
    '.dbbkbbbbbbkbbd.',
    '.dbbkbllllbkbbd.',
    '.dbbbllkkllbbbd.',
    '.dbbbllllllbbbd.',
    '..dbbbllllbbbd..',
    '...dddbbbbddd...',
    '..dbbbbbbbbbbd..',
    '.dbbdbllllbdbbd.',
    '.dbbdbllllbdbbd.',
    '..ddbbllllbbdd..',
    '...dbbbbbbbbd...',
    '..dbbbd..dbbbd..',
    '..ddddd..ddddd..'
  ];
  const draw = rows => {
    const canvas = document.createElement('canvas'), pen = canvas.getContext('2d');
    canvas.width = Math.max(...rows.map(r => r.length)); canvas.height = rows.length;
    rows.forEach((row, y) => [...row].forEach((c, x) => { if (COLOURS[c]) { pen.fillStyle = COLOURS[c]; pen.fillRect(x, y, 1, 1); } }));
    return canvas.toDataURL();
  };
  const icons = [draw(MERLION), draw(BEAR)], COUNT = 12;
  document.querySelectorAll('.landing, .app').forEach(place => {
    const layer = document.createElement('div');
    layer.className = 'falling'; layer.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < COUNT; i++) {
      const icon = document.createElement('img'), time = 18 + Math.random() * 12;
      icon.src = icons[i % 2]; icon.alt = ''; icon.draggable = false;
      // One icon per column so they never bunch up; a negative delay starts them part-way down.
      icon.style.left = `${((i * 5 % COUNT) + .15 + Math.random() * .5) / COUNT * 100}%`;
      icon.style.width = `${i % 2 ? 30 : 40}px`;
      icon.style.animationDuration = `${time}s`;
      icon.style.animationDelay = `${-Math.random() * time}s`;
      icon.style.setProperty('--sway', `${(Math.random() < .5 ? -1 : 1) * (10 + Math.random() * 18)}px`);
      layer.append(icon);
    }
    place.prepend(layer);
  });
})();
