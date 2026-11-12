// A tool's logo as an inline SVG, built node by node (never from markup) and drawn in the tool's colour.
import type { ToolInfo } from '../tools/toolInfo';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * The tool's logo: an <svg class="tool-logo" viewBox="0 0 24 24" role="img" aria-label=name> holding a
 * <title> with the name and one <path d fill=colour>. The colour is an attribute, so the stylesheet's
 * `fill: currentColor` in a high-contrast theme overrides it.
 */
export function toolLogo(info: ToolInfo): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'tool-logo');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', info.name);
  const title = document.createElementNS(SVG_NS, 'title');
  title.textContent = info.name;
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', info.logo.path);
  path.setAttribute('fill', info.logo.colour);
  svg.append(title, path);
  return svg;
}
