import './tokens.css';
import './integration.css';

// A stand-in booking page (gray wireframe from the Figma "좌석 선택" frame).
// Its own seat map drives the widget through the public embed script.
const slug = new URLSearchParams(location.search).get('publication');
const status = document.querySelector('#status');
const grid = document.querySelector('#seats');

if (!slug) status.textContent = '운영자 화면에서 게시한 공연의 연동 예시 링크로 열어 주세요.';
else {
  try {
    const response = await fetch(`/api/v1/publications/${encodeURIComponent(slug)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    const seats = data.publication.model.seats;
    const sections = [...new Set(seats.map(s => s.section))];
    document.querySelector('#map-title').textContent = sections.length === 1 ? `좌석 선택 · ${sections[0]}` : '좌석 선택';
    // While the widget compares two seats, mark both on this map: A is the
    // remembered seat, B the one picked last (also this page's selection).
    const markCompare = (a, b) => {
      for (const button of grid.querySelectorAll('.seat')) {
        const letter = button.dataset.label === a ? 'A' : button.dataset.label === b ? 'B' : '';
        if (letter) button.dataset.compare = letter; else delete button.dataset.compare;
        button.textContent = letter;
      }
    };
    const widget = window.SightCheck.create({container: document.querySelector('#embed'), publicationId: slug, onEvent: event => {
      if (event.type === 'unavailable') {status.textContent = '시야 안내가 멈춘 상태예요. 좌석 선택은 그대로 할 수 있어요.'; markCompare(null, null);}
      if (event.type === 'compare-changed') markCompare(event.a, event.b);
    }});
    // Rows in section order, seats left to right, like a booking site's own map.
    const rows = new Map();
    for (const seat of seats) {
      const key = `${seat.section}\u0000${seat.row}`;
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key).push(seat);
    }
    for (const row of rows.values()) {
      const line = document.createElement('div');
      line.className = 'seat-row';
      for (const seat of row.sort((a, b) => a.x - b.x)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'seat';
        // CSS tooltip (shows at once); the native `title` popup is slow and unstyled.
        button.dataset.tip = `${seat.section} ${seat.label}`;
        button.dataset.label = seat.label;
        button.setAttribute('aria-label', `좌석 ${seat.section} ${seat.label}`);
        button.setAttribute('aria-pressed', 'false');
        button.onclick = () => {
          for (const other of grid.querySelectorAll('.seat')) other.setAttribute('aria-pressed', String(other === button));
          document.querySelector('#selection').textContent = '선택한 좌석 1석';
          widget.selectSeat(seat.label);
        };
        line.append(button);
      }
      grid.append(line);
    }
    status.textContent = '';
    // Keep the widget for the back/forward cache; only a real unload removes it.
    window.addEventListener('pagehide', event => {if (!event.persisted) widget.destroy();});
  } catch (error) {
    status.textContent = error.message || '게시된 공연을 불러오지 못했어요.';
  }
}
