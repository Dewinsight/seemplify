// The small icons for menus, buttons and table rows, on a 24 grid.
//
// Things are solid soft shapes with rounded cut-outs, like the product marks
// and the action icons. Directions and controls (arrows, plus, close) are one
// thick rounded stroke. Nothing is thinner than 1.8, so it holds at 16px.
//
// a = add, c = cut out of what is there, o = put on top with a clear edge round it.
const f = (n) => +n.toFixed(2);
export const S = (d, w = 1.9) => ({ d, w });                         // a rounded stroke
export const P = (d, r = 0) => ({ d, fill: true, w: r * 2 });        // a filled shape, corners softened by r
export const dot = (x, y, r) => P(`M${f(x - r)} ${y}A${r} ${r} 0 1 0 ${f(x + r)} ${y}A${r} ${r} 0 1 0 ${f(x - r)} ${y}Z`);
export const ring = (x, y, r, w = 2.2) => ({ ...dot(x, y, r), fill: false, w });
export const box = (x, y, w, h, r = 3.4) => {
  const q = Math.min(r * 1.25, w / 2, h / 2), k = q * .3; // a softer corner than a plain radius
  return P(`M${f(x + q)} ${f(y)}H${f(x + w - q)}C${f(x + w - k)} ${f(y)} ${f(x + w)} ${f(y + k)} ${f(x + w)} ${f(y + q)}V${f(y + h - q)}C${f(x + w)} ${f(y + h - k)} ${f(x + w - k)} ${f(y + h)} ${f(x + w - q)} ${f(y + h)}H${f(x + q)}C${f(x + k)} ${f(y + h)} ${f(x)} ${f(y + h - k)} ${f(x)} ${f(y + h - q)}V${f(y + q)}C${f(x)} ${f(y + k)} ${f(x + k)} ${f(y)} ${f(x + q)} ${f(y)}Z`);
};
export const frame = (x, y, w, h, r = 3.4, s = 2.1) => ({ ...box(x, y, w, h, r), fill: false, w: s });
const a = (...v) => ({ a: v }), c = (...v) => ({ c: v }), o = (...v) => ({ o: v });

const T = 2.3; // stroke of a control
const person = (x, y, k = 1) => [dot(x, f(y + 4.2 * k), f(4.2 * k)), box(x - 7.4 * k, y + 9.8 * k, 14.8 * k, 9.4 * k, 4.6 * k)];
const page = box(4, 2, 16, 20, 3.6);
const cal = [box(2.8, 4, 18.4, 17.6, 4), S('M8 2.9V6M16 2.9V6', 2.4)];
const calTop = S('M6.6 9.6H17.4', 1.8);
const board = [box(3.8, 3.8, 16.4, 18.2, 3.8), box(7.6, 1.6, 8.8, 5, 2.2)];
const clip = [a(box(3.8, 3.8, 16.4, 18.2, 3.8)), o(box(8, 1.6, 8, 4.4, 2))];
const face = dot(12, 12, 10);
const shield = P('M12 3L19 5.6V11.4C19 16 16 19 12 20.8C8 19 5 16 5 11.4V5.6Z', 1.2);
const bubble = P('M4 9.6C4 6 7 4 12 4S20 6 20 9.6V11.4C20 15 17 17 12 17H10.6L6.8 19.8L6.6 16.2C5 15.2 4 13.6 4 11.4Z', 1.3);
const env = box(2, 4.4, 20, 15.2, 4);
const flap = S('M5.8 9L10.6 12.6Q12 13.6 13.4 12.6L18.2 9');
const star = 'M12 3.6L14.5 8.9L20.3 9.7L16.1 13.7L17.1 19.5L12 16.7L6.9 19.5L7.9 13.7L3.7 9.7L9.5 8.9Z';
const heart = 'M12 19.6C7 16.2 3.6 13.2 3.6 9.3C3.6 6.5 5.7 4.8 7.9 4.8C9.6 4.8 11.1 5.7 12 7.2C12.9 5.7 14.4 4.8 16.1 4.8C18.3 4.8 20.4 6.5 20.4 9.3C20.4 13.2 17 16.2 12 19.6Z';
const flagMark = 'M6.8 4H17.2V19.4L12 15.8L6.8 19.4Z';
const pen = P('M4.4 19.6L5.4 15.2L15.4 5.2Q16.6 4 17.8 5.2L18.8 6.2Q20 7.4 18.8 8.6L8.8 18.6Z', 1.2);
const penCut = S('M13.4 7.4L16.6 10.6', 1.7);
const bell = [P('M12 3.2C8.4 3.2 6.6 5.8 6.6 9V12.4L5 15.6H19L17.4 12.4V9C17.4 5.8 15.6 3.2 12 3.2Z', 1.2), S('M10.2 20.4H13.8', 2.4)];
const house = P('M4.4 11L12 4.4L19.6 11V18.4Q19.6 19.8 18.2 19.8H5.8Q4.4 19.8 4.4 18.4Z', 1.5);
const chip = [box(5, 5, 14, 14, 3.4), S('M9 2.8V5M15 2.8V5M9 19V21.2M15 19V21.2M2.8 9H5M2.8 15H5M19 9H21.2M19 15H21.2', 2)];
const mic = [box(8, 1.8, 8, 13, 4), S('M4.8 11.6C4.8 15.6 8 18.2 12 18.2S19.2 15.6 19.2 11.6M12 18.4V21.2', 2.1)];
const speaker = P('M3.6 9.6H6.6L11 5.8V18.2L6.6 14.4H3.6Z', 1.3);
const cam = [box(1.8, 5, 14, 14, 3.8), P('M18.2 10.4L21 8.4V15.6L18.2 13.6Z', 1)];
const slash = [o(S('M4 4L20 20', 2.2))];
const bulb = [P('M12 2.4C7.8 2.4 5 5.4 5 9.2C5 11.6 6.2 13.2 7.4 14.6C8 15.3 8.3 16 8.4 16.8H15.6C15.7 16 16 15.3 16.6 14.6C17.8 13.2 19 11.6 19 9.2C19 5.4 16.2 2.4 12 2.4Z', .3), S('M9.8 20.4H14.2', 2.5)];
const screen = [box(1.8, 3.4, 20.4, 13.6, 3.4), S('M8.4 20.6H15.6M12 17V20.6', 2.2)];
const thumb = [box(2.2, 10, 4.4, 11, 1.8), P('M9.4 11.2L12.4 4.2C14.2 3.8 15.2 5 15 6.8L14.6 9.4H18.6C20 9.4 20.8 10.4 20.5 11.7L19 18.2C18.7 19.4 17.9 20 16.8 20H9.4Z', .9)];
const cog = [dot(12, 12, 7.2), S(Array.from({ length: 8 }, (_, i) => { const t = i * Math.PI / 4; return `M${f(12 + 6.4 * Math.cos(t))} ${f(12 + 6.4 * Math.sin(t))}L${f(12 + 8.4 * Math.cos(t))} ${f(12 + 8.4 * Math.sin(t))}`; }).join(''), 3.6)];
const book = [P('M3.4 5.4C6.4 4.2 9 4.6 11 6V19.6C9 18.2 6.4 17.8 3.4 19Z', 1.1), P('M20.6 5.4C17.6 4.2 15 4.6 13 6V19.6C15 18.2 17.6 17.8 20.6 19Z', 1.1)];
const folder = P('M3.4 6.4Q3.4 5 4.8 5H8.8L11 7.4H19.2Q20.6 7.4 20.6 8.8V17.4Q20.6 19 19 19H5Q3.4 19 3.4 17.4Z', 1.4);
const parcel = [box(2.4, 8.6, 19.2, 13, 3.4), box(2.4, 2.8, 19.2, 7, 2.6)];
const drop = 'M12 3V15M7 10.4L12 15.4L17 10.4', lift = 'M12 15.4V3.4M7 8.2L12 3.2L17 8.2', tray = 'M4 16.4V18Q4 20.6 6.6 20.6H17.4Q20 20.6 20 18V16.4';
const link1 = 'M10.2 13.8C11.8 15.4 14 15.4 15.6 13.8L19.2 10.2C20.8 8.6 20.8 6.4 19.2 4.8C17.6 3.2 15.4 3.2 13.8 4.8L12.8 5.8', link2 = 'M13.8 10.2C12.2 8.6 10 8.6 8.4 10.2L4.8 13.8C3.2 15.4 3.2 17.6 4.8 19.2C6.4 20.8 8.6 20.8 10.2 19.2L11.2 18.2';
const node = (x, y, r = 3) => dot(x, y, r);
const eyes = (y, x1 = 8.6, x2 = 15.4, h = 4) => S(`M${x1} ${y}V${y + h}M${x2} ${y}V${y + h}`, 2.1); // the two eyes of the Seemplify mark
const bars = [box(3, 12, 4.6, 9, 2), box(9.7, 3, 4.6, 18, 2), box(16.4, 8, 4.6, 13, 2)];
const cylinder = P('M4 6C4 3.6 7.4 2.4 12 2.4S20 3.6 20 6V18C20 20.4 16.6 21.6 12 21.6S4 20.4 4 18Z');

/* A small round badge at the lower right says what is done to the thing. */
const signs = {
  plus: S('M18 15.6V20.4M15.6 18H20.4', 1.8), minus: S('M15.6 18H20.4', 1.8), x: S('M16.2 16.2L19.8 19.8M19.8 16.2L16.2 19.8', 1.8),
  check: S('M15.6 18.2L17.3 19.9L20.4 16.4', 1.8), clock: S('M18 15.4V18.2L19.9 19.4', 1.7), up: S('M18 20.4V15.8M15.9 17.7L18 15.6L20.1 17.7', 1.7),
  heart: P('M18 20.6L15.6 18.2C14.6 17 16.6 15.4 18 17C19.4 15.4 21.4 17 20.4 18.2Z'), cog: ring(18, 18, 1.6, 1.7), bang: S('M18 15.3V18.2M18 20.6V20.7', 1.8),
  pause: S('M16.6 16.2V19.8M19.4 16.2V19.8', 1.7),
};
const badge = (base, sign) => [...base, o(dot(18, 18, 5)), c(signs[sign])];
const plain = (...v) => [a(...v)];

// name: [drawing, 'Lucide names it stands in for', 'Material names it stands in for', the filled version if it has one]
export const shapes = {
  // Directions and controls
  close: [plain(S('M5.6 5.6L18.4 18.4M18.4 5.6L5.6 18.4', T)), 'X', 'Close'],
  check: [plain(S('M4.6 12.8L9.6 17.8L19.6 6.8', 2.5)), 'Check', 'Check Done'],
  checks: [plain(S('M2.4 12.8L6.8 17.2L15 8M11.8 16.6L12.6 17.2L21.6 7', T)), 'CheckCheck', 'DoneAll'],
  plus: [plain(S('M12 4.6V19.4M4.6 12H19.4', T)), 'Plus', 'Add AddRounded'],
  minus: [plain(S('M4.6 12H19.4', T)), 'Minus', 'Remove'],
  'chevron-down': [plain(S('M5.8 9.2L12 15.4L18.2 9.2', T)), 'ChevronDown', 'ExpandMore'],
  'chevron-up': [plain(S('M5.8 14.8L12 8.6L18.2 14.8', T)), 'ChevronUp', 'ExpandLess'],
  'chevron-left': [plain(S('M14.8 5.8L8.6 12L14.8 18.2', T)), 'ChevronLeft', ''],
  'chevron-right': [plain(S('M9.2 5.8L15.4 12L9.2 18.2', T)), 'ChevronRight', ''],
  'chevrons-up-down': [plain(S('M7 9L12 4.2L17 9M7 15L12 19.8L17 15', T)), 'ChevronsUpDown', ''],
  'arrow-right': [plain(S('M4 12H19.6M13.4 5.6L19.8 12L13.4 18.4', T)), 'ArrowRight MoveRight', 'ArrowForward'],
  'arrow-left': [plain(S('M20 12H4.4M10.6 5.6L4.2 12L10.6 18.4', T)), 'ArrowLeft', 'ArrowBack'],
  'arrow-up': [plain(S('M12 20V4.4M5.6 10.6L12 4.2L18.4 10.6', T)), 'ArrowUp', 'ArrowUpward'],
  'arrow-down': [plain(S('M12 4V19.6M5.6 13.4L12 19.8L18.4 13.4', T)), 'ArrowDown', 'ArrowDownward'],
  'arrow-up-right': [plain(S('M6 18L17.6 6.4M8.4 6H18V15.6', T)), 'ArrowUpRight', ''],
  'arrow-down-right': [plain(S('M6 6L17.6 17.6M18 8.4V18H8.4', T)), 'ArrowDownRight', ''],
  'arrow-up-down': [plain(S('M7.4 20V4.6M3.4 8.4L7.4 4.4L11.4 8.4M16.6 4V19.4M12.6 15.6L16.6 19.6L20.6 15.6', 2.1)), 'ArrowUpDown', ''],
  'arrow-left-right': [plain(S('M20 7.4H4.6M8.4 3.4L4.4 7.4L8.4 11.4M4 16.6H19.4M15.6 12.6L19.6 16.6L15.6 20.6', 2.1)), 'ArrowLeftRight ArrowRightLeft GitCompareArrows', 'Compare'],
  external: [plain(S('M10.4 4.6H7.6Q4 4.6 4 8.2V16.4Q4 20 7.6 20H15.8Q19.4 20 19.4 16.4V13.6M14 3.8H20.2V10M20 4L11.4 12.6', 2.2)), 'ExternalLink', 'OpenInNew Launch'],
  menu: [plain(S('M4 6.4H20M4 12H20M4 17.6H20', T)), 'Menu', ''],
  'more-horizontal': [plain(dot(5, 12, 2.1), dot(12, 12, 2.1), dot(19, 12, 2.1)), 'MoreHorizontal', 'MoreHoriz'],
  'more-vertical': [plain(dot(12, 5, 2.1), dot(12, 12, 2.1), dot(12, 19, 2.1)), 'MoreVertical', 'MoreVert'],
  grip: [plain(...[5, 12, 19].flatMap((y) => [dot(8.4, y, 1.9), dot(15.6, y, 1.9)])), 'GripVertical', ''],
  dot: [plain(dot(12, 12, 3)), 'Dot', ''],
  record: [plain(dot(12, 12, 8)), '', 'FiberManualRecord'],
  refresh: [plain(S('M19.6 8.4C18.2 5.6 15.4 3.8 12 3.8C8 3.8 4.8 6.6 4 10.2M4.4 15.6C5.8 18.4 8.6 20.2 12 20.2C16 20.2 19.2 17.4 20 13.8M20 3.8V8.6H15.2M4 20.2V15.4H8.8', 2.2)), 'RefreshCw RefreshCcw RotateCw', 'Refresh'],
  restart: [plain(S('M4 4V9H9M4.4 8.8C5.8 5.8 8.6 3.9 12 3.9C16.6 3.9 20.2 7.5 20.2 12S16.6 20.1 12 20.1C8.6 20.1 5.7 18.2 4.4 15.2', 2.2)), 'RotateCcw', 'ReplayOutlined'],
  undo: [plain(S('M8.6 3.8L3.9 8.5L8.6 13.2M4.2 8.5H14.2C17.6 8.5 20.1 10.9 20.1 14.2S17.6 19.9 14.2 19.9H9.6', T)), 'Undo2', ''],
  redo: [plain(S('M15.4 3.8L20.1 8.5L15.4 13.2M19.8 8.5H9.8C6.4 8.5 3.9 10.9 3.9 14.2S6.4 19.9 9.8 19.9H14.4', T)), 'Redo2', ''],
  reply: [plain(S('M9 5L3.8 10.2L9 15.4M4 10.2H12.6C17 10.2 20.2 13 20.2 18.6', T)), 'Reply', ''],
  'reply-all': [plain(S('M12.4 5L7.2 10.2L12.4 15.4M7.4 5L2.4 10.2L7.4 15.4M7.6 10.2H14.4C18.6 10.2 21.4 13 21.4 18.6', 2.1)), 'ReplyAll', ''],
  forward: [plain(S('M15 5L20.2 10.2L15 15.4M20 10.2H11.4C7 10.2 3.8 13 3.8 18.6', T)), 'Forward', ''],
  search: [plain(ring(10.6, 10.6, 6.6, 2.5), S('M15.8 15.8L20.2 20.2', 2.8)), 'Search', 'Search'],
  'zoom-in': [plain(ring(10.6, 10.6, 7, 2.2), S('M16 16L20.4 20.4', 2.6), S('M10.6 7.8V13.4M7.8 10.6H13.4', 1.9)), 'ZoomIn', ''],
  'zoom-out': [plain(ring(10.6, 10.6, 7, 2.2), S('M16 16L20.4 20.4', 2.6), S('M7.8 10.6H13.4', 1.9)), 'ZoomOut', ''],
  scan: [plain(S('M3.4 8V6.4Q3.4 3.4 6.4 3.4H8M16 3.4H17.6Q20.6 3.4 20.6 6.4V8M8 20.6H6.4Q3.4 20.6 3.4 17.6V16', 2.1), ring(12, 11.6, 3.6, 2.1), S('M15 14.8L19.8 19.6', 2.4)), 'ScanSearch', ''],
  maximize: [plain(S('M14 4H20V10M19.8 4.2L13.8 10.2M10 20H4V14M4.2 19.8L10.2 13.8', 2.2)), 'Maximize2', ''],
  minimize: [plain(S('M20 10.2H13.8V4M14 10L20 4M4 13.8H10.2V20M10 14L4 20', 2.2)), 'Minimize2', ''],
  'to-line': [plain(S('M12 3.6V15M6.8 10.2L12 15.4L17.2 10.2M4.6 20.2H19.4', T)), 'ArrowDownToLine', ''],
  // Choices and status
  circle: [plain(ring(12, 12, 8.6, 2.2)), 'Circle', 'RadioButtonUnchecked', plain(face)],
  'circle-dot': [plain(ring(12, 12, 8.6, 2.2), dot(12, 12, 3.8)), 'CircleDot', ''],
  square: [plain(frame(4, 4, 16, 16, 4, 2.2)), 'Square', '', plain(box(3, 3, 18, 18, 4.4))],
  stop: [plain(box(4.6, 4.6, 14.8, 14.8, 3.8)), '', 'Stop StopRounded'],
  'stop-circle': [[a(face), c(box(8.2, 8.2, 7.6, 7.6, 2))], 'StopCircle', ''],
  forbidden: [plain(ring(12, 12, 8.8, 2.3), S('M6 6L18 18', 2.2)), 'Ban CircleOff CircleSlash', ''],
  success: [[a(face), c(S('M7.6 12.4L10.7 15.5L16.4 9', 2.2))], 'CheckCircle2 CheckCircle CircleCheck', 'CheckCircle CheckCircleOutline TaskAlt'],
  error: [[a(face), c(S('M8.8 8.8L15.2 15.2M15.2 8.8L8.8 15.2', 2.1))], 'XCircle', ''],
  'plus-circle': [[a(face), c(S('M12 7.6V16.4M7.6 12H16.4', 2.1))], 'PlusCircle', ''],
  'minus-circle': [[a(face), c(S('M7.6 12H16.4', 2.1))], '', 'RemoveCircleOutline'],
  alert: [[a(face), c(S('M12 6.8V12.4M12 16.6V16.7', 2.3))], 'AlertCircle CircleAlert', 'ErrorOutline'],
  info: [[a(face), c(S('M12 11.6V17M12 7.4V7.5', 2.3))], 'Info', ''],
  help: [[a(face), c(S('M9.2 9.4C9.2 7.8 10.4 6.8 12 6.8S14.8 7.8 14.8 9.3C14.8 11.4 12 11.4 12 13.4M12 16.9V17', 2.1))], 'HelpCircle CircleHelp', 'HelpOutline'],
  pending: [[a(face), c(dot(7.6, 12, 1.4), dot(12, 12, 1.4), dot(16.4, 12, 1.4))], '', 'Pending'],
  warning: [[a(P('M12 4.6L20 18.6H4Z', 2.2)), c(S('M12 9.2V13.2M12 16.8V16.9', 2.2))], 'AlertTriangle TriangleAlert', 'Warning WarningAmber'],
  checkbox: [[a(box(2.8, 2.8, 18.4, 18.4, 4.6)), c(S('M7.6 12.4L10.7 15.5L16.4 9', 2.2))], 'CheckSquare CheckSquare2', ''],
  badge: [plain(P('M12 3L14.8 4.9L18.2 5L18.8 8.4L21 11.2L19.2 14.2L19 17.6L15.6 18.4L12.8 20.6L9.8 18.8L6.2 18.8L5.2 15.4L3 12.6L4.8 9.6L5 6.2L8.4 5.4Z', 1)), 'Badge', ''],
  verified: [[a(P('M12 3L14.8 4.9L18.2 5L18.8 8.4L21 11.2L19.2 14.2L19 17.6L15.6 18.4L12.8 20.6L9.8 18.8L6.2 18.8L5.2 15.4L3 12.6L4.8 9.6L5 6.2L8.4 5.4Z', 1)), c(S('M8 12.2L10.8 15L16 9.2', 2.1))], 'BadgeCheck', ''],
  'toggle-off': [plain(frame(2.6, 6.2, 18.8, 11.6, 4.6, 2.1), dot(8.4, 12, 2.6)), 'ToggleLeft', ''],
  'toggle-on': [[a(box(1.6, 5.2, 20.8, 13.6, 5.4)), c(dot(15.6, 12, 3.6))], 'ToggleRight', ''],
  // Media
  play: [plain(P('M7.6 5.4V18.6L18.4 12Z', 2)), 'Play', 'PlayArrow PlayArrowRounded'],
  'play-circle': [[a(face), c(P('M10.2 8.8V15.2L15.4 12Z', .9))], 'PlayCircle', 'PlayCircle'],
  pause: [plain(box(5, 4, 5, 16, 2), box(14, 4, 5, 16, 2)), 'Pause', 'Pause'],
  'pause-circle': [[a(face), c(S('M9.4 8.8V15.2M14.6 8.8V15.2', 2.4))], 'PauseCircle', ''],
  mic: [plain(...mic), 'Mic Mic2', 'Mic MicNoneOutlined'],
  'mic-off': [[a(...mic), ...slash], 'MicOff', 'MicOffOutlined'],
  volume: [plain(speaker, S('M15.2 9C16.6 10.6 16.6 13.4 15.2 15M18.2 6.4C21 9.6 21 14.4 18.2 17.6', 2.1)), 'Volume2', 'VolumeUpOutlined'],
  mute: [plain(speaker, S('M15.6 9.4L20.8 14.6M20.8 9.4L15.6 14.6', 2.1)), 'VolumeX', ''],
  video: [plain(...cam), 'Video', 'VideoCall VideocamOutlined'],
  'video-off': [[a(...cam), ...slash], '', 'VideocamOffOutlined'],
  camera: [[a(box(2, 6, 20, 14.6, 4), box(7.4, 3.2, 9.2, 6, 2.4)), c(ring(12, 13, 3.4, 2))], 'Camera', ''],
  image: [[a(box(2.4, 3.4, 19.2, 17.2, 4.2)), c(dot(8.2, 8.8, 1.8), S('M5.8 17L10.4 12.6L13 15L15.8 11.8L18.4 14.6', 1.9))], 'Image ImageIcon', ''],
  headphones: [plain(S('M4.2 15V12.4C4.2 7.8 7.6 4.4 12 4.4S19.8 7.8 19.8 12.4V15', 2.2), box(2.8, 13, 5.4, 8, 2.3), box(15.8, 13, 5.4, 8, 2.3)), 'Headphones', ''],
  sound: [plain(S('M3.4 10.4V13.6M7.7 7V17M12 3.8V20.2M16.3 8.4V15.6M20.6 10.4V13.6', 2.4)), 'AudioLines', ''],
  broadcast: [plain(dot(12, 12, 2.6), S('M8 8C5.8 10.2 5.8 13.8 8 16M16 8C18.2 10.2 18.2 13.8 16 16M4.9 4.9C1 8.8 1 15.2 4.9 19.1M19.1 4.9C23 8.8 23 15.2 19.1 19.1', 2)), 'Radio', ''],
  // People
  people: [[a(...person(16.2, 3, .82)), o(...person(8.6, 3.2, .95))], 'Users UsersRound', 'People Groups'],
  person: [plain(...person(12, 2.2, 1.02)), 'User UserRound', 'Person'],
  'person-circle': [[a(face), c(dot(12, 9.6, 2.9), box(7.2, 14.2, 9.6, 4, 2))], 'CircleUserRound', ''],
  'person-add': [badge(plain(...person(10, 2.2, 1)), 'plus'), 'UserPlus', ''],
  'person-remove': [badge(plain(...person(10, 2.2, 1)), 'minus'), 'UserMinus', ''],
  'person-off': [badge(plain(...person(10, 2.2, 1)), 'x'), 'UserX', ''],
  'person-check': [badge(plain(...person(10, 2.2, 1)), 'check'), 'UserCheck UserRoundCheck', ''],
  'person-settings': [badge(plain(...person(10, 2.2, 1)), 'cog'), 'UserCog', ''],
  directory: [[a(box(4.4, 2, 17.2, 20, 3.8), S('M2.8 7.4H5M2.8 12H5M2.8 16.6H5', 2.2)), c(dot(13, 8.8, 2.5), box(8.6, 13.4, 8.8, 4.4, 2.1))], 'Contact', ''],
  // Documents
  file: [[a(page), c(S('M13.4 1.6V6Q13.4 8.6 16 8.6H20.6', 1.8))], 'File', ''],
  document: [[a(page), c(S('M8.4 7.4H15.6M8.4 12H15.6M8.4 16.6H12.2'))], 'FileText ScrollText NotebookTabs', 'Description ArticleOutlined Notes'],
  'file-up': [[a(page), c(S('M12 16.8V8M8.6 11L12 7.6L15.4 11', 2))], 'FileUp', ''],
  'file-down': [[a(page), c(S('M12 7.2V16M8.6 13L12 16.4L15.4 13', 2))], 'FileDown', ''],
  'file-help': [[a(page), c(S('M9.6 9.4C9.6 8 10.6 7.2 12 7.2S14.4 8 14.4 9.3C14.4 11.2 12 11.2 12 13.2M12 16.6V16.7', 2))], 'FileQuestion', ''],
  spreadsheet: [[a(page), c(S('M8 8.4H16M8 12.4H16M8 16.4H16M12 8.4V16.4', 1.6))], 'FileSpreadsheet', ''],
  'file-sign': [[a(page), c(S('M8.4 7.4H13'), S('M8 15.6C9.6 11.4 11 11.4 10.8 13.6C10.6 15.6 12.4 15.6 13 14.2C13.6 15.8 14.8 15.8 16 15.2', 1.7))], 'FileSignature', ''],
  'file-search': [[a(page), c(ring(11.4, 10.6, 2.8, 1.8), S('M13.6 12.8L15.8 15.2', 2))], 'FileSearch', ''],
  'file-code': [[a(page), c(S('M10 8.8L7.8 11.6L10 14.4M14 8.8L16.2 11.6L14 14.4', 1.8))], 'FileJson', ''],
  'file-check': [[a(page), c(S('M8.4 12.4L11 15L15.8 9.4', 2.1))], 'FileCheck FileCheck2', ''],
  'file-add': [[a(page), c(S('M12 8V16M8 12H16', 2.1))], 'FilePlus2', ''],
  'file-video': [[a(page), c(P('M10 8.8V15.2L15 12Z', .8))], 'FileVideo', ''],
  'file-warning': [[a(page), c(S('M12 7.6V12.4M12 16.3V16.4', 2.2))], 'FileWarning', ''],
  'file-clock': [badge(plain(box(3, 2, 15.6, 19.6, 3.6)), 'clock'), 'FileClock', ''],
  'file-edit': [[a(page), c(S('M8.4 7.4H15.6M8.4 11.4H11.4')), o(P('M12.6 20.6L13.2 17.8L18.8 12.2L21 14.4L15.4 20Z', .7))], 'FilePenLine', ''],
  files: [[a(box(8, 1.8, 13, 16, 3.2)), o(box(3, 6.2, 13, 16, 3.2)), c(S('M6.8 12H12.2M6.8 16.4H10.4', 1.8))], 'Files FileStack', ''],
  copy: [[a(box(8.2, 2, 13.8, 13.8, 3.6)), o(box(2, 8.2, 13.8, 13.8, 3.6))], 'Copy', 'ContentCopy ContentCopyOutlined'],
  receipt: [[a(P('M5.4 4.8Q5.4 3.2 7 3.2H17Q18.6 3.2 18.6 4.8V20.4L16.4 18.8L14.2 20.4L12 18.8L9.8 20.4L7.6 18.8L5.4 20.4Z', 1.1)), c(S('M8.6 8H15.4M8.6 12.4H15.4'))], 'ReceiptText', ''],
  clipboard: [clip, 'Clipboard', ''],
  'clipboard-check': [[...clip, c(S('M8.2 13.8L11 16.6L16 10.8', 2.1))], 'ClipboardCheck', ''],
  'clipboard-list': [[...clip, c(S('M8.2 11.4H15.8M8.2 16.2H13'))], 'ClipboardList', 'Assignment'],
  'clipboard-paste': [[...clip, c(S('M12 10V17M9 14.2L12 17.2L15 14.2'))], 'ClipboardPaste', ''],
  checklist: [plain(S('M3 6.4L4.8 8.2L8.2 4.4M3 16.4L4.8 18.2L8.2 14.4', 2.1), S('M12.4 6.6H20.6M12.4 16.8H20.6', 2.4)), 'ListChecks ListTodo', ''],
  list: [plain(...[5.6, 12, 18.4].map((y) => dot(4.4, y, 1.7)), S('M9.6 5.6H20.4M9.6 12H20.4M9.6 18.4H20.4', T)), 'List', ''],
  'list-numbers': [plain(S('M3.2 4.6L4.9 3.8V9M3.2 14.6C4.6 13.4 6.4 14.4 5.8 15.9L3.2 19.4H6.4', 1.8), S('M10.6 6.4H20.4M10.6 17H20.4', T)), 'ListOrdered', ''],
  'list-add': [plain(S('M3.8 6H20.2M3.8 12H12M3.8 18H9.6M17.6 12.8V20.4M13.8 16.6H21.4', T)), 'ListPlus', ''],
  // Dates and time
  calendar: [[a(...cal), c(calTop)], 'Calendar', 'Event EventOutlined'],
  'calendar-days': [[a(...cal), c(calTop, dot(8, 13.6, 1.25), dot(12, 13.6, 1.25), dot(16, 13.6, 1.25), dot(8, 17.4, 1.25), dot(12, 17.4, 1.25))], 'CalendarDays', 'EventNote'],
  'calendar-check': [[a(...cal), c(calTop, S('M8.6 15.2L11 17.6L15.6 12.8', 2))], 'CalendarCheck CalendarCheck2', ''],
  'calendar-clock': [badge([a(...cal), c(calTop)], 'clock'), 'CalendarClock', ''],
  'calendar-add': [badge([a(...cal), c(calTop)], 'plus'), 'CalendarPlus', ''],
  'calendar-heart': [[a(...cal), c(calTop, P('M12 18.4L8.8 15.4C7.4 13.6 10 11.6 12 13.8C14 11.6 16.6 13.6 15.2 15.4Z', .2))], 'CalendarHeart', ''],
  clock: [[a(face), c(S('M12 6.8V12.4L15.6 14.6', 2.1))], 'Clock Clock3', 'AccessTime Schedule'],
  history: [plain(S('M3.6 4.2V9H8.4M4 8.8C5.4 5.8 8.4 3.8 12 3.8C16.6 3.8 20.2 7.4 20.2 12S16.6 20.2 12 20.2C8.4 20.2 5.4 18.2 4 15.2M12 8V12.4L15 14.2', 2.1)), 'History', 'History WorkHistory'],
  timer: [[a(dot(12, 13.6, 8.4), S('M9.6 2.6H14.4', 2.4)), c(S('M12 9.4V14', 2.1))], 'Timer TimerReset', ''],
  hourglass: [plain(P('M6.8 3.6H17.2C17.2 8.6 14.6 9.8 13.4 12C14.6 14.2 17.2 15.4 17.2 20.4H6.8C6.8 15.4 9.4 14.2 10.6 12C9.4 9.8 6.8 8.6 6.8 3.6Z', 1.2)), 'Hourglass', ''],
  snooze: [[a(face), c(S('M9 8.4H15L9 15.6H15', 2.1))], '', 'Snooze'],
  // Money
  wallet: [[a(box(2, 5.4, 20, 15.4, 4), box(4.4, 2.8, 13, 6, 2.2)), c(dot(16.8, 13.2, 1.7))], 'Wallet WalletCards', ''],
  card: [[a(box(1.8, 4.4, 20.4, 15.2, 4)), c(S('M1 9.6H23', 2), S('M6 15H9.4', 1.9))], 'CreditCard', ''],
  coins: [[a(dot(15.4, 8.6, 6.6)), o(dot(8.8, 15.2, 6.8)), c(S('M8.8 12.8V17.6', 2))], 'Coins', ''],
  dollar: [plain(S('M12 2.6V21.4M16.8 7.4C16 5.8 14.2 5 12 5C9.2 5 7.2 6.2 7.2 8.4C7.2 13 16.8 10.8 16.8 15.6C16.8 17.8 14.8 19 12 19C9.6 19 7.8 18.2 7 16.4', 2.2)), 'DollarSign', ''],
  'dollar-circle': [[a(face), c(S('M12 5.8V18.2M15 9.2C14.6 8.2 13.4 7.8 12 7.8C10.2 7.8 9 8.6 9 9.9C9 12.8 15 11.4 15 14.2C15 15.5 13.8 16.2 12 16.2C10.4 16.2 9.2 15.6 8.8 14.6', 1.8))], 'CircleDollarSign', ''],
  cash: [[a(box(1.6, 5, 20.8, 14, 3.6)), c(ring(12, 12, 2.7, 1.9), dot(5.6, 12, 1.1), dot(18.4, 12, 1.1))], 'Banknote', ''],
  bank: [plain(P('M4 8.6L12 4L20 8.6Z', 1.4), S('M6.6 12.6V16M12 12.6V16M17.4 12.6V16', 2.7), S('M4 20.2H20', 2.5)), 'Landmark', ''],
  savings: [[a(P('M5 12.4C5 8.8 8 6.6 12 6.6C13.2 6.6 14.2 6.8 15.2 7.2L18 5.6V9C18.8 9.8 19.2 10.6 19.6 11.4H20.6V15H19C18.4 16 17.6 16.8 16.6 17.4V19.6H13.8V18.4H10.4V19.6H7.6V17C6 16 5 14.4 5 12.4Z', 1.1)), c(dot(15.6, 11.4, 1.1), S('M9.4 9.6H12', 1.7))], 'PiggyBank', ''],
  percent: [plain(S('M18.4 5.6L5.6 18.4', T), ring(7, 7, 2.6, 2.2), ring(17, 17, 2.6, 2.2)), 'Percent', ''],
  calculator: [[a(box(3.8, 1.8, 16.4, 20.4, 3.8)), c(S('M8 6.8H16', 2.3), ...[12, 16.8].flatMap((y) => [8.2, 12, 15.8].map((x) => dot(x, y, 1.25))))], 'Calculator', 'Calculate'],
  // Results
  bars: [plain(...bars), 'BarChart3 BarChart BarChart2', 'Assessment AssessmentOutlined'],
  pie: [plain(P('M10.4 4.2A8.2 8.2 0 1 0 19.8 13.6H10.4Z', 1), P('M14 3.4A8.6 8.6 0 0 1 20.6 10H14Z', 1)), 'PieChart ChartPie', 'PieChart'],
  'line-chart': [plain(S('M3.6 3.6V17Q3.6 20.4 7 20.4H20.4M7.8 14.6L11.6 10.2L14.6 12.6L19.6 6.4', T)), 'LineChart', 'Insights'],
  'area-chart': [plain(S('M3.4 3.6V17.2Q3.4 20.6 6.8 20.6H20.6', 2.2), P('M7.8 12.6L11.4 8.4L14.6 11L18.8 6.6V16H7.8Z', 1.2)), 'AreaChart', ''],
  'trending-up': [plain(S('M3 17L9 10.8L13 14.8L20.6 7.2M14.6 6.6H21V13', 2.4)), 'TrendingUp', 'TrendingUp'],
  'trending-down': [plain(S('M3 7L9 13.2L13 9.2L20.6 16.8M14.6 17.4H21V11', 2.4)), 'TrendingDown', 'TrendingDown'],
  activity: [plain(S('M2.6 12H6.6L9.4 4.4L14.6 19.6L17.4 12H21.4', T)), 'Activity', 'Timeline'],
  gauge: [[a(P('M4 18.6C2.8 16.8 2.4 15.2 2.4 13.6C2.4 8.2 6.8 4.2 12 4.2S21.6 8.2 21.6 13.6C21.6 15.2 21.2 16.8 20 18.6Z', .6)), c(S('M12 14.4L16 9.4', 2.1), dot(12, 14.6, 1.9))], 'Gauge CircleGauge', ''],
  radar: [plain(ring(12, 12, 8.8, 2.1), S('M12 12L17.8 6.2', 2.1), S('M8.6 9A4.6 4.6 0 1 0 16.4 11', 2), dot(12, 12, 1.9)), 'Radar', ''],
  target: [[a(face), c(ring(12, 12, 5.6, 2))], 'Target Goal', 'TrackChanges'],
  flag: [plain(S('M5 3.2V20.8', 2.5), P('M8.2 5.2C10.4 3.8 12.6 4 14.6 5C16.2 5.8 17.6 5.8 19.2 5.2V13.2C17.6 14 16 14 14.4 13.2C12.4 12.2 10.4 12 8.2 13.4Z', .9)), '', 'Flag'],
  trophy: [plain(P('M7.6 4H16.4V9.2C16.4 12 14.6 13.8 12 13.8S7.6 12 7.6 9.2Z', 1.1), S('M5.6 5.4H3.6C3.4 8.6 4.6 10.6 7 11M18.4 5.4H20.4C20.6 8.6 19.4 10.6 17 11', 1.9), S('M12 14V18', 2.4), S('M8 20.4H16', 2.6)), 'Trophy', 'EmojiEvents'],
  medal: [[a(P('M6.4 3H10L12 7L14 3H17.6L14.8 9H9.2Z', .8)), o(dot(12, 15, 6.6)), c(S('M12 12.8V17.2', 2))], 'Medal', ''],
  award: [[a(P('M8.2 13L7 20.4L12 17.8L17 20.4L15.8 13Z', 1)), o(dot(12, 9, 6.8)), c(dot(12, 9, 2.3))], 'Award', ''],
  crown: [plain(P('M4.2 8L8.2 11L12 5.2L15.8 11L19.8 8L18.4 16H5.6Z', 1.3), S('M6.4 20.4H17.6', 2.4)), 'Crown', ''],
  star: [plain({ d: star, w: 2 }), 'Star', '', plain(P(star, 1.1))],
  'star-solid': [plain(P(star, 1.1)), '', 'Star'],
  'star-half': [[a({ d: star, w: 2 }, P('M12 3.6V16.7L6.9 19.5L7.9 13.7L3.7 9.7L9.5 8.9Z'))], 'StarHalf', ''],
  // Messages
  mail: [[a(env), c(flap)], 'Mail', 'MailOutline'],
  'mail-open': [[a(P('M3.4 9.6L12 3.6L20.6 9.6V18Q20.6 19.8 18.8 19.8H5.2Q3.4 19.8 3.4 18Z', 1.4)), c(S('M6.4 11.4L10.6 14.2Q12 15.2 13.4 14.2L17.6 11.4'))], 'MailOpen', ''],
  'mail-check': [badge([a(box(2, 3.4, 19, 14.8, 4)), c(S('M5.6 7.8L10.1 11.2Q11.5 12.2 12.9 11.2L17.4 7.8'))], 'check'), 'MailCheck', ''],
  'mail-add': [badge([a(box(2, 3.4, 19, 14.8, 4)), c(S('M5.6 7.8L10.1 11.2Q11.5 12.2 12.9 11.2L17.4 7.8'))], 'plus'), 'MailPlus', ''],
  inbox: [[a(P('M6.4 4.2H17.6L20.8 12.4V17.8Q20.8 19.8 18.8 19.8H5.2Q3.2 19.8 3.2 17.8V12.4Z', 1.3)), c(S('M4.6 12.6H8.2C8.6 14.8 10 16 12 16S15.4 14.8 15.8 12.6H19.4'))], 'Inbox', ''],
  send: [[a(P('M3.8 5.2L20 12L3.8 18.8L6 12Z', 1.6)), c(S('M7 12H12.6', 1.9))], 'Send', 'Send'],
  at: [plain(ring(12, 12, 3.6, 2.1), S('M15.6 8.4V13.2C15.6 15 16.6 15.8 17.8 15.8C19.6 15.8 20.4 14.2 20.4 12C20.4 7.2 16.8 3.6 12 3.6S3.6 7.2 3.6 12S7.2 20.4 12 20.4C13.8 20.4 15.4 20 16.8 19', 2.1)), 'AtSign', ''],
  attach: [plain(S('M19.6 11.2L11.8 19C9.8 21 6.8 21 4.8 19S2.8 14 4.8 12L12.8 4C14.2 2.6 16.4 2.6 17.8 4S19.2 7.6 17.8 9L10 16.8C9.3 17.5 8.2 17.5 7.5 16.8S6.8 15 7.5 14.3L14.4 7.4', 2.1)), 'Paperclip', 'AttachFile'],
  chat: [[a(bubble), c(eyes(8.6, 9.2, 14.8, 3.6))], 'MessageSquare MessageCircle', 'Chat Comment'],
  'chat-text': [[a(bubble), c(S('M8 8.6H16M8 12.4H12.8'))], 'MessageSquareText', 'Feedback'],
  'chat-reply': [[a(bubble), c(S('M11 7.4L8 10.4L11 13.4M8.4 10.4H16'))], 'MessageSquareReply', ''],
  'chat-edit': [[a(bubble), c(S('M9 13L9.4 11L13.6 6.8L15.2 8.4L11 12.6Z', 1.6))], '', 'RateReview'],
  chats: [[a(P('M11 3.4H18Q20.8 3.4 20.8 6.2V9.4Q20.8 12 18.4 12.2V14.4L15.6 12.2H11Q8.2 12.2 8.2 9.4V6.2Q8.2 3.4 11 3.4Z', 1.1)), o(P('M6 8.8H12.6Q15.4 8.8 15.4 11.6V14.6Q15.4 17.4 12.6 17.4H9L6 20V17.4Q3.2 17.2 3.2 14.6V11.6Q3.2 8.8 6 8.8Z', 1.1))], '', 'ForumOutlined QuestionAnswer'],
  quote: [plain(P('M4.4 12.4V10.6C4.4 7.8 6 6 9 5.8V8.4C7.8 8.6 7.2 9.4 7.2 10.8H9.6V17H4.4Z', 1), P('M14.4 12.4V10.6C14.4 7.8 16 6 19 5.8V8.4C17.8 8.6 17.2 9.4 17.2 10.8H19.6V17H14.4Z', 1)), 'Quote', ''],
  announce: [plain(P('M4 9.8Q4 8.4 5.4 8.4H9.6L18.6 4V17.6L9.6 13.6H5.4Q4 13.6 4 12.2Z', 1.4), S('M8.4 16V19.6', 2.8)), 'Megaphone', ''],
  bell: [plain(...bell), 'Bell', 'NotificationsNone'],
  'bell-ringing': [plain(...bell, S('M3 8.4C3.2 6.4 4 4.8 5.2 3.4M21 8.4C20.8 6.4 20 4.8 18.8 3.4', 1.9)), 'BellRing', 'NotificationsActive'],
  phone: [plain(P('M5 4.6Q5.6 4 6.6 4H8.4L10 8.4L8 10.2C9.2 12.6 11.4 14.8 13.8 16L15.6 14L20 15.6V17.4Q20 18.4 19.4 19Q18.4 20 17 20C10 19.6 4.4 14 4 7Q4 5.6 5 4.6Z', 1.2)), 'Phone', ''],
  'phone-end': [plain(P('M3.6 11.6C8.4 7.6 15.6 7.6 20.4 11.6V14.6L16.4 15.4L15.4 12.6C13.2 12 10.8 12 8.6 12.6L7.6 15.4L3.6 14.6Z', 1.4)), '', 'CallEndOutlined'],
  // Places and layout
  home: [[a(house), c(S('M12 15V19', 3.4))], 'Home House', ''],
  building: [[a(box(4, 2, 16, 20, 3.4)), c(...[6.8, 11.4].flatMap((y) => [dot(9, y, 1.3), dot(15, y, 1.3)]), S('M12 18V23', 3.4))], 'Building2 Building', 'Business'],
  briefcase: [[a(box(2, 6.6, 20, 14, 3.8), frame(8, 3.4, 8, 7, 2.2, 2.2)), c(S('M2 12.6H9M15 12.6H22', 1.8), S('M12 11.8V13.6', 2.2))], 'Briefcase BriefcaseBusiness', ''],
  dashboard: [plain(box(2.6, 2.6, 8.6, 10.4, 2.8), box(12.8, 2.6, 8.6, 6.2, 2.6), box(2.6, 14.6, 8.6, 6.8, 2.6), box(12.8, 10.4, 8.6, 11, 2.8)), 'LayoutDashboard', ''],
  apps: [plain(...[2.6, 12.8].flatMap((x) => [2.6, 12.8].map((y) => box(x, y, 8.6, 8.6, 2.8)))), 'LayoutGrid', 'Apps'],
  layout: [plain(box(2.4, 3, 19.2, 5.6, 2.3), box(2.4, 10.4, 6.4, 10.6, 2.3), box(10.6, 10.4, 11, 10.6, 2.6)), 'Layout LayoutTemplate', ''],
  panel: [[a(box(2.2, 3.2, 19.6, 17.6, 4)), c(box(10, 5.4, 9.6, 13.2, 2.2))], 'PanelLeft', ''],
  'panel-close': [[a(box(2.2, 3.2, 19.6, 17.6, 4)), c(S('M8.6 3V21', 1.8), S('M16.4 9L13.4 12L16.4 15', 2))], 'PanelLeftClose', ''],
  'panel-open': [[a(box(2.2, 3.2, 19.6, 17.6, 4)), c(S('M8.6 3V21', 1.8), S('M13.6 9L16.6 12L13.6 15', 2))], 'PanelLeftOpen', ''],
  'panel-right-close': [[a(box(2.2, 3.2, 19.6, 17.6, 4)), c(S('M15.4 3V21', 1.8), S('M7.6 9L10.6 12L7.6 15', 2))], 'PanelRightClose', ''],
  table: [[a(box(2.4, 3.2, 19.2, 17.6, 4)), c(S('M2 9.4H22M2 15H22M10 9.4V22', 1.7))], 'Table2', ''],
  columns: [plain(box(2.8, 3, 5.2, 18, 2.2), box(9.4, 3, 5.2, 11, 2.2), box(16, 3, 5.2, 14.6, 2.2)), 'Kanban', ''],
  'folder-board': [[a(folder), c(S('M8 11.4V15.6M12 11.4V13.4M16 11.4V14.6', 2))], 'FolderKanban', ''],
  folder: [[a(folder), c(S('M6.2 11.6H17.8', 1.8))], 'FolderOpen', ''],
  layers: [[a(P('M4 15.6L12 19.8L20 15.6L12 11.4Z', 1.2)), o(P('M4 8.4L12 12.8L20 8.4L12 4Z', 1.4))], 'Layers Layers3', ''],
  package: [[a(P('M12 3.4L19.6 7.4V16.6L12 20.6L4.4 16.6V7.4Z', 1.5)), c(S('M4.6 8L12 12L19.4 8M12 12V21', 1.8))], 'Package', ''],
  'package-check': [badge([a(P('M12 3.4L19.6 7.4V16.6L12 20.6L4.4 16.6V7.4Z', 1.5)), c(S('M4.6 8L12 12L19.4 8M12 12V21', 1.8))], 'check'), 'PackageCheck', ''],
  archive: [[a(parcel[0]), o(parcel[1]), c(S('M9.8 14H14.2', 2.1))], 'Archive', ''],
  cart: [plain(S('M2.6 3.8H4.4Q5.4 3.8 5.6 4.8L7.4 14.8', 2.2), P('M7 7H20L18.4 13.6H8.2Z', 1.3), dot(9.2, 19.2, 1.9), dot(17, 19.2, 1.9)), 'ShoppingCart', ''],
  'map-pin': [[a(P('M12 21.6C7.6 17.6 4.4 14 4.4 9.8C4.4 5.4 7.8 2.2 12 2.2S19.6 5.4 19.6 9.8C19.6 14 16.4 17.6 12 21.6Z', .3)), c(dot(12, 9.8, 2.9))], 'MapPin', 'LocationOn'],
  map: [[a(P('M3.6 6.4L9 4.4L15 6.4L20.4 4.4V17.6L15 19.6L9 17.6L3.6 19.6Z', 1.3)), c(S('M9 4V17.4M15 6.6V20', 1.8))], 'Map', ''],
  globe: [[a(face), c(S('M2 12H22M12 2C7.4 7.4 7.4 16.6 12 22M12 2C16.6 7.4 16.6 16.6 12 22', 1.6))], 'Globe Globe2', ''],
  // Settings and safety
  settings: [[a(...cog), c(dot(12, 12, 3.1))], 'Settings Cog', 'Settings SettingsOutlined'],
  sliders: [[a(S('M3.4 7H20.6M3.4 17H20.6', 2.3), dot(8.4, 7, 4), dot(15.6, 17, 4)), c(dot(8.4, 7, 1.6), dot(15.6, 17, 1.6))], 'Settings2 SlidersHorizontal', ''],
  filter: [plain(P('M4.4 5.2H19.6L14 12.2V17.2L10 19.4V12.2Z', 1.5)), 'Filter', 'FilterList'],
  shield: [plain(shield), 'Shield', 'Security ShieldOutlined'],
  'shield-check': [[a(shield), c(S('M8.4 11.8L11 14.4L15.8 9', 2.1))], 'ShieldCheck', ''],
  'shield-alert': [[a(shield), c(S('M12 7.6V12M12 15.7V15.8', 2.2))], 'ShieldAlert', ''],
  'shield-off': [[a(shield), c(S('M9.4 9L14.6 14.2M14.6 9L9.4 14.2', 2))], 'ShieldX', ''],
  lock: [[a(box(3.8, 9.8, 16.4, 12, 3.8), S('M7.8 11V7.4C7.8 5 9.6 3.2 12 3.2S16.2 5 16.2 7.4V11', 2.3)), c(S('M12 14.4V17.2', 2.3))], 'Lock LockKeyhole', 'LockOutlined'],
  key: [[a(dot(7.8, 15.2, 5.8), S('M11.6 11.6L19.6 3.8M16 7.4L19.4 10.8', 2.6)), c(dot(7.2, 15.8, 1.9))], 'Key KeyRound', ''],
  'sign-out': [plain(S('M9.6 3.8H7.2Q3.8 3.8 3.8 7.2V16.8Q3.8 20.2 7.2 20.2H9.6M9.4 12H20M15.6 7.4L20.2 12L15.6 16.6', T)), 'LogOut', ''],
  'sign-in': [plain(S('M14.4 3.8H16.8Q20.2 3.8 20.2 7.2V16.8Q20.2 20.2 16.8 20.2H14.4M3.8 12H14.4M10 7.4L14.6 12L10 16.6', T)), 'LogIn', ''],
  // Working on something
  pen: [[a(pen), c(penCut)], 'Pencil Edit2 Edit3 PenLine', 'Edit EditOutlined'],
  'edit-box': [[a(S('M11 4.6H7.4Q3.8 4.6 3.8 8.2V16.6Q3.8 20.2 7.4 20.2H15.8Q19.4 20.2 19.4 16.6V13', 2.2)), o(P('M9.6 14.4L10.2 11.8L17.8 4.2Q18.8 3.4 19.8 4.2Q20.6 5.2 19.8 6.2L12.2 13.8Z', .8))], 'Edit SquarePen', 'EditNote'],
  signature: [plain(S('M3 14.6C6 6.4 9.4 4 9.6 7C9.8 10 6.6 15 8.6 15C10.4 15 11.2 11 12.6 11S12.4 14.8 14 14.8S16 12.6 17.2 12.6S18.4 14.4 20.8 14', 2.1), S('M4 19.8H20', 2.1)), 'Signature', ''],
  eraser: [[a(P('M4.8 14.2L13 6Q14.2 4.8 15.4 6L18.6 9.2Q19.8 10.4 18.6 11.6L12 18.2H8.8L4.8 15.8Q4 15 4.8 14.2Z', 1.2), S('M13.4 20.4H20', 2.2)), c(S('M9.4 9.6L15 15.2', 1.8))], 'Eraser', ''],
  trash: [[a(P('M6 8.6H18L17.2 19Q17 20.8 15.2 20.8H8.8Q7 20.8 6.8 19Z', 1), S('M4.2 6H19.8', 2.3), S('M9.4 3.4H14.6', 2.4)), c(S('M10 12V17M14 12V17', 1.8))], 'Trash2 Trash', 'Delete DeleteOutline'],
  save: [[a(P('M4.4 6Q4.4 4.4 6 4.4H15.6L19.6 8.4V18Q19.6 19.6 18 19.6H6Q4.4 19.6 4.4 18Z', 1.6)), c(S('M8.6 3V7.4H13.8V3', 1.8), dot(12, 14.4, 2.5))], 'Save', 'Save SaveOutlined'],
  download: [plain(S(`${drop}${tray}`, T)), 'Download', 'Download DownloadOutlined'],
  upload: [plain(S(`${lift}${tray}`, T)), 'Upload', ''],
  share: [plain(S('M7 12L17 6.4M7 12L17 17.6', 2), node(6.2, 12, 3.4), node(17.6, 5.8, 3.4), node(17.6, 18.2, 3.4)), 'Share2', ''],
  print: [[a(box(6, 2, 12, 8, 2.2)), o(box(2, 7.6, 20, 10.4, 3.4)), o(box(6.6, 13.4, 10.8, 8.4, 2.2)), c(dot(17.8, 11, 1.1))], 'Printer', 'Print'],
  link: [plain(S(`${link1}${link2}`, 2.2)), 'Link Link2', 'Link'],
  unlink: [plain(S('M15.6 13.8L19.2 10.2C20.8 8.6 20.8 6.4 19.2 4.8C17.6 3.2 15.4 3.2 13.8 4.8L10.4 8.2M8.4 10.2L4.8 13.8C3.2 15.4 3.2 17.6 4.8 19.2C6.4 20.8 8.6 20.8 10.2 19.2L13.6 15.8M4 4L20 20', 2.1)), 'Unlink', 'LinkOff'],
  unplug: [plain(P('M6.6 11.4L12.6 17.4C10.8 19.2 8 19.4 6.2 17.8S4.8 13.2 6.6 11.4Z', .9), P('M11.4 6.6L17.4 12.6C19.2 10.8 19.4 8 17.8 6.2S13.2 4.8 11.4 6.6Z', .9), S('M5.6 18.4L3.2 20.8M18.4 5.6L20.8 3.2', 2.2)), 'Unplug', ''],
  pin: [plain(P('M8.6 4H15.4L14.6 9.6L17.6 13.8H6.4L9.4 9.6Z', 1.3), S('M12 14V21', 2.2)), 'Pin', ''],
  'pin-off': [[a(P('M8.6 4H15.4L14.6 9.6L17.6 13.8H6.4L9.4 9.6Z', 1.3), S('M12 14V21', 2.2)), ...slash], 'PinOff', ''],
  bookmark: [plain({ d: flagMark, w: 2.2 }), 'Bookmark', '', plain(P(flagMark, 1.1))],
  crop: [plain(S('M6.6 2.6V14.4Q6.6 17.4 9.6 17.4H21.4M2.6 6.6H14.4Q17.4 6.6 17.4 9.6V21.4', T)), 'Crop', ''],
  palette: [[a(P('M12 2.4C6.6 2.4 2.4 6.6 2.4 12S6.6 21.6 12 21.6C13.8 21.6 14.4 20.4 13.8 19C13 17 14 15.8 15.8 15.8H18C20.4 15.8 21.6 14.2 21.6 11.6C21.6 6.4 17.4 2.4 12 2.4Z')), c(dot(7.4, 12.4, 1.5), dot(10, 7.6, 1.5), dot(15.2, 7.8, 1.5))], 'Palette', ''],
  pointer: [plain(P('M5.4 5L18.8 10.2L13 12.8L10.4 18.6Z', 1.5)), 'MousePointer2', ''],
  click: [plain(P('M9.6 9.6L20 13.6L15.6 15.6L13.6 20Z', 1.2), S('M8 2.6V5M2.6 8H5M4.2 4.2L5.8 5.8', 2)), 'MousePointerClick', ''],
  // Ideas and technology
  idea: [plain(...bulb), 'Lightbulb', 'Lightbulb LightbulbOutlined EmojiObjects'],
  brain: [[a(P('M12 4.2C10.6 2.6 7.6 3 7 5.4C4.8 5.8 4 8 4.8 9.8C3 11.4 3.2 14.2 5 15.2C5.2 18.2 8.2 19.6 10 18.8C10.8 20 13.2 20 14 18.8C15.8 19.6 18.8 18.2 19 15.2C20.8 14.2 21 11.4 19.2 9.8C20 8 19.2 5.8 17 5.4C16.4 3 13.4 2.6 12 4.2Z', .8)), c(S('M12 6.4V17M8.4 9.4C9.4 9.4 10 10 10.2 11M15.6 9.4C14.6 9.4 14 10 13.8 11', 1.7))], 'Brain BrainCircuit', 'Psychology'],
  assistant: [[a(box(3, 6.4, 18, 14.6, 4.4), S('M12 3V7', 2.3)), c(eyes(11.4, 8.8, 15.2, 4))], 'Bot', 'SmartToy'],
  chip: [[a(...chip), c(eyes(10, 9.8, 14.2, 4))], 'Cpu', ''],
  rocket: [[a(P('M12 2.8C15.6 5 17 8.4 16.6 13.4L15 16.4H9L7.4 13.4C7 8.4 8.4 5 12 2.8Z', .8), P('M5.6 12.6L6.8 17L4 18.6V15.4Z', .8), P('M18.4 12.6L17.2 17L20 18.6V15.4Z', .8), S('M12 19.4V21.2', 2.4)), c(dot(12, 9.4, 1.9))], 'Rocket', 'Rocket RocketLaunch'],
  zap: [plain(P('M13 3.4L5.6 13.4H11L10.4 20.6L18.4 10.4H12.8Z', 1.1)), 'Zap', ''],
  book: [plain(...book), 'BookOpen BookOpenText', 'MenuBook MenuBookOutlined'],
  'book-check': [badge(plain(...book), 'check'), 'BookOpenCheck', ''],
  library: [plain(box(2.6, 3, 5, 18, 1.8), box(9, 3, 5, 18, 1.8), P('M16.6 5.4L18.6 4.8L21 18L19 18.6Z', 1.3)), 'Library LibraryBig', ''],
  graduation: [[a(P('M6.4 11V16C8 18.4 16 18.4 17.6 16V11Z', 1.1), S('M20.8 9.6V15.4', 2)), o(P('M3 9L12 4.8L21 9L12 13.2Z', 1.2))], 'GraduationCap', 'School'],
  branch: [plain(S('M6.4 6V18M17.6 8.4C17.6 13 11 12 7 15.4', 2.1), node(6.4, 5.4, 3.2), node(6.4, 18.6, 3.2), node(17.6, 6.4, 3.2)), 'GitBranch', ''],
  workflow: [plain(box(2.6, 2.6, 8.4, 8.4, 2.6), box(13, 13, 8.4, 8.4, 2.6), S('M6.8 11V14.2Q6.8 17.2 9.8 17.2H13', 2.2)), 'Workflow', ''],
  network: [plain(box(8.2, 2.4, 7.6, 6.8, 2.4), box(1.8, 14.8, 7.6, 6.8, 2.4), box(14.6, 14.8, 7.6, 6.8, 2.4), S('M12 9V12M5.6 15V14Q5.6 12 7.6 12H16.4Q18.4 12 18.4 14V15', 2.1)), 'Network', 'AccountTree'],
  route: [plain(S('M8.4 18H14.6C17 18 18.2 16.6 18.2 15S17 12 14.6 12H9.4C7 12 5.8 10.6 5.8 9S7 6 9.4 6H15.6', 2.2), node(5.6, 18, 3), node(18.4, 6, 3)), 'Route Waypoints', ''],
  server: [[a(box(2.6, 2.8, 18.8, 8.4, 3), box(2.6, 12.8, 18.8, 8.4, 3)), c(S('M6.8 7H8.8M6.8 17H8.8', 2.1))], 'Server', ''],
  database: [[a(cylinder), c(S('M4 9C6 11 9 11.6 12 11.6S18 11 20 9M4 14.8C6 16.8 9 17.4 12 17.4S18 16.8 20 14.8', 1.7))], 'Database', ''],
  monitor: [plain(...screen), 'Monitor', ''],
  'monitor-up': [[a(...screen), c(S('M12 13.4V7.6M9.4 9.6L12 7L14.6 9.6'))], 'MonitorUp', ''],
  'monitor-check': [[a(...screen), c(S('M8.6 10.2L11 12.6L15.4 7.8', 2))], 'MonitorCheck', ''],
  devices: [[a(box(1.8, 4, 16.6, 11.6, 3), S('M6 19H11', 2.2)), o(box(14.2, 8.6, 8, 13, 2.6))], 'MonitorSmartphone', ''],
  smartphone: [[a(box(5.6, 1.8, 12.8, 20.4, 3.4)), c(S('M10.8 18H13.2', 2))], 'Smartphone', ''],
  tablet: [[a(box(3.6, 1.8, 16.8, 20.4, 3.4)), c(S('M10.8 18H13.2', 2))], 'Tablet', ''],
  wifi: [plain(S('M2.8 9.4C8 4.6 16 4.6 21.2 9.4M6.2 13.2C9.6 10.2 14.4 10.2 17.8 13.2', 2.2), dot(12, 17.6, 2.2)), 'Wifi', ''],
  'wifi-off': [[a(S('M2.8 9.4C8 4.6 16 4.6 21.2 9.4M6.2 13.2C9.6 10.2 14.4 10.2 17.8 13.2', 2.2), dot(12, 17.6, 2.2)), ...slash], 'WifiOff', ''],
  eye: [[a(P('M2.4 12C4.6 8 8 5.8 12 5.8S19.4 8 21.6 12C19.4 16 16 18.2 12 18.2S4.6 16 2.4 12Z', .8)), c(ring(12, 12, 2.7, 2))], 'Eye', 'Visibility'],
  'eye-off': [[a(P('M2.4 12C4.6 8 8 5.8 12 5.8S19.4 8 21.6 12C19.4 16 16 18.2 12 18.2S4.6 16 2.4 12Z', .8)), c(ring(12, 12, 2.7, 2)), ...slash], 'EyeOff', ''],
  sun: [plain(dot(12, 12, 4.6), S('M12 2.6V4M12 20V21.4M2.6 12H4M20 12H21.4M5.4 5.4L6.3 6.3M17.7 17.7L18.6 18.6M18.6 5.4L17.7 6.3M6.3 17.7L5.4 18.6', 2.3)), 'Sun', ''],
  moon: [plain(P('M10.4 3.6C9.2 9.6 13.8 14.6 20.2 13.8C18.8 17.8 15.4 20.2 11.6 20.2C6.8 20.2 3.6 16.6 3.6 12.2C3.6 8 6.4 4.6 10.4 3.6Z', .9)), 'Moon', ''],
  'thumbs-up': [plain(...thumb), 'ThumbsUp', 'ThumbUp'],
  'thumbs-down': [[...plain(...thumb), { turn: 180 }], 'ThumbsDown', ''],
  heart: [plain({ d: heart, w: 2.1 }), 'Heart', '', plain(P(heart, 1.05))],
  care: [[a(P(heart, 1.05)), c(S('M7 11.4H9.6L11 8.8L13 13.6L14.4 11.4H17', 1.8))], 'HeartHandshake', ''],
  growth: [plain(S('M12 20.6V11', 2.3), P('M11 12.6C6.8 13 4.2 10.6 4.2 6.4C8.6 6 11 8.4 11 12.6Z', .8), P('M13 9.8C13 5.8 15.6 3.4 19.8 3.8C19.8 7.8 17.2 10.2 13 9.8Z', .8), S('M7.6 20.8H16.4', 2.2)), 'Sprout', ''],
  coffee: [plain(P('M4.8 9H16.4V15.4Q16.4 19.2 12.6 19.2H8.6Q4.8 19.2 4.8 15.4Z', 1.1), S('M17.4 10.4H18.4C20.4 10.4 21.2 11.6 21.2 13S20.4 15.6 18.4 15.6H17.4M8 2.8V5M13 2.8V5', 2)), 'Coffee', ''],
  cookie: [[a(P('M12.4 2.6C6.8 2.4 2.4 6.6 2.4 12S6.6 21.6 12 21.6S21.6 17.4 21.4 12C19.4 12.4 17.6 11.2 17.4 9.2C14.8 9.2 13 6.4 14 4.2Z', .3)), c(dot(8, 9.6, 1.4), dot(8.6, 15.4, 1.4), dot(14, 14.8, 1.4))], 'Cookie', ''],
  syringe: [[a(P('M5.8 14.4L13.4 6.8L17.2 10.6L9.6 18.2L5.8 18.2Z', 1.1), S('M15.4 8.6L19 5M16.6 2.8L21.2 7.4M6 18L3 21', 2.1)), c(S('M10.4 11.4L12.2 13.2', 1.7))], 'Syringe', ''],
  flask: [[a(P('M9.6 4H14.4V9.4L19 17.6Q19.8 20 17.4 20H6.6Q4.2 20 5 17.6L9.6 9.4Z', 1.1), S('M8 3.2H16', 2.3)), c(S('M8.4 15H15.6', 1.9))], 'Beaker FlaskConical TestTube', ''],
  bug: [[a(box(6.6, 7.6, 10.8, 13.6, 5), S('M8.4 6.6L6.8 4M15.6 6.6L17.2 4M2.8 14H6.6M17.4 14H21.2M4 7.8L7.2 10M20 7.8L16.8 10M4 20.2L7.2 18M20 20.2L16.8 18', 2)), c(S('M12 11V18', 1.9))], 'Bug', ''],
  balance: [plain(S('M12 4V19.6M5.4 6.4H18.6', 2.2), S('M8.4 20.4H15.6', 2.4), P('M2.8 13.6H8.2C8.2 15.4 7.2 16.4 5.5 16.4S2.8 15.4 2.8 13.6Z', .9), P('M15.8 13.6H21.2C21.2 15.4 20.2 16.4 18.5 16.4S15.8 15.4 15.8 13.6Z', .9), S('M5.5 7V13M18.5 7V13', 1.6)), 'Scale', 'Balance'],
  smile: [[a(face), c(dot(8.6, 9.6, 1.35), dot(15.4, 9.6, 1.35), S('M7.8 14C9.6 16.6 14.4 16.6 16.2 14', 2))], '', 'SentimentSatisfied'],
  frown: [[a(face), c(dot(8.6, 9.6, 1.35), dot(15.4, 9.6, 1.35), S('M7.8 16.2C9.6 13.6 14.4 13.6 16.2 16.2', 2))], '', 'SentimentDissatisfied'],
  // Writing tools
  bold: [plain(S('M7 4.4V19.6M7 4.6H12.4C14.8 4.6 16.2 6 16.2 8.1S14.8 11.6 12.4 11.6H7M7 11.6H13.2C15.8 11.6 17.4 13.2 17.4 15.5S15.8 19.4 13.2 19.4H7', 2.9)), 'Bold', ''],
  italic: [plain(S('M10 4.6H17.6M6.4 19.4H14M14 4.6L10 19.4', T)), 'Italic', ''],
  underline: [plain(S('M6.6 3.8V10.4C6.6 13.6 8.8 15.8 12 15.8S17.4 13.6 17.4 10.4V3.8M5.4 20.4H18.6', T)), 'Underline', ''],
  strikethrough: [plain(S('M16.8 7.2C16 5.2 14.2 4.2 12 4.2C9.2 4.2 7.2 5.6 7.2 7.8M7 16.4C7.8 18.6 9.6 19.8 12 19.8C14.8 19.8 17 18.4 17 16M3.8 12H20.2', T)), 'Strikethrough', ''],
  heading: [plain(S('M3.4 5.4V18.6M11.4 5.4V18.6M3.4 12H11.4M15.6 12.2C17 9.8 20.6 11 20 13.6C19.6 15.2 17 16.4 15.6 18.6H20.6', 2.2)), 'Heading2', ''],
  paragraph: [plain(P('M10.8 4.4H12V13.2H10.8C7.8 13.2 5.8 11.4 5.8 8.8S7.8 4.4 10.8 4.4Z', .9), S('M12.4 4.6H19M12.4 4.6V20M17 4.6V20', 2.1)), 'Pilcrow', ''],
  type: [plain(S('M4.6 7.2V4.8H19.4V7.2M12 4.8V19.2M9 19.4H15', T)), 'Type', ''],
  'align-left': [plain(S('M4 5.6H20M4 12H13.4M4 18.4H17', T)), 'AlignLeft', ''],
  'clear-format': [plain(S('M4 6.8V4.6H17.6V6.8M11 4.6L8.4 18.6M6 19H11M15 14.6L20.4 20M20.4 14.6L15 20', 2.2)), 'RemoveFormatting', ''],
  'text-field': [plain(S('M8.8 7H6.4Q3 7 3 10.4V13.6Q3 17 6.4 17H8.8M15.2 7H17.6Q21 7 21 10.4V13.6Q21 17 17.6 17H15.2M12 4V20M9.8 3.4H14.2M9.8 20.6H14.2', 2)), 'TextCursorInput', ''],
  hash: [plain(S('M9.6 3.8L7.4 20.2M16.6 3.8L14.4 20.2M4.4 8.8H20.2M3.8 15.2H19.6', 2.2)), 'Hash', ''],
  code: [plain(S('M7.4 6.4L2.8 12L7.4 17.6M16.6 6.4L21.2 12L16.6 17.6M13.6 4.6L10.4 19.4', 2.2)), 'Code Code2', ''],
  braces: [plain(S('M8.6 3.8H7.6Q5 3.8 5 6.4V9.4Q5 12 3 12Q5 12 5 14.6V17.6Q5 20.2 7.6 20.2H8.6M15.4 3.8H16.4Q19 3.8 19 6.4V9.4Q19 12 21 12Q19 12 19 14.6V17.6Q19 20.2 16.4 20.2H15.4', 2.1)), 'Braces', ''],
};
