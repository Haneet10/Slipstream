// Small silhouettes for the shape picker, drawn from the same outlines the solver uses.
import { AIRFOIL, CAR, WHEELS } from '../shapes.js';

const NS = 'http://www.w3.org/2000/svg';

function poly(pts, sx, sy, ox, oy) {
  return pts.map(([x, y]) => `${(ox + x * sx).toFixed(2)},${(oy - y * sy).toFixed(2)}`).join(' ');
}

export function specimenIcon(kind) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 64 30');
  svg.setAttribute('aria-hidden', 'true');
  let body = '';
  switch (kind) {
    case 'airfoil': body = `<polygon class="solid" points="${poly(AIRFOIL, 56, 56, 4, 17)}"/>`; break;
    case 'cylinder': body = '<circle class="solid" cx="32" cy="15" r="9.5"/>'; break;
    case 'car': body = `<polygon class="solid" points="${poly(CAR, 56, 56, 4, 24)}"/>`
      + WHEELS.map(([x, y, r]) => `<circle class="solid" cx="${(4 + x * 56).toFixed(2)}" cy="${(24 - y * 56).toFixed(2)}" r="${(r * 56).toFixed(2)}"/>`).join(''); break;
    case 'plate': body = '<polygon class="solid" points="12.4,22.9 51.2,6.2 52.4,8.9 13.6,25.6"/>'; break;
    case 'sketch': body = '<path class="stroke" d="M10 20c4-9 10-12 15-8s3 9 9 8 7-11 13-11 7 6 7 6"/><path class="stroke" d="M45 24l9-9 2.5 2.5-9 9H45z"/>'; break;
  }
  svg.innerHTML = body;
  return svg;
}
