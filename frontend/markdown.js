// Простой Markdown для описаний и комментариев: **жирный**, *курсив*, `код`,
// ссылки [текст](https://…) и просто https://…, списки «- » и «1. », заголовки «# », блоки кода ```.
// Результат собирается из DOM-элементов и textContent, а не через innerHTML:
// что бы ни написал человек, это останется текстом и не выполнится как код страницы.

// Порядок важен: код раньше жирного, жирный раньше курсива.
const MD_INLINE = new RegExp([
  '`([^`\\n]+)`',                                  // 1 — код
  '\\*\\*([^*\\n]+)\\*\\*',                        // 2 — жирный
  '\\*([^*\\s][^*\\n]*)\\*',                       // 3 — курсив
  '\\[([^\\]\\n]+)\\]\\((https?:\\/\\/[^\\s)]+)\\)', // 4, 5 — [текст](ссылка)
  '(https?:\\/\\/[^\\s<]*[^\\s<.,;:!?)»"\'])',      // 6 — голая ссылка
].join('|'), 'g');

function mdLink(href, text) {
  const a = document.createElement('a');
  a.href = href; // только http(s): регулярное выражение не пропустит javascript:
  a.textContent = text;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}

function mdInline(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(MD_INLINE)) {
    if (m.index > last) out.push(document.createTextNode(text.slice(last, m.index)));
    let el;
    if (m[1] !== undefined) {
      el = document.createElement('code');
      el.textContent = m[1];
    } else if (m[2] !== undefined) {
      el = document.createElement('strong');
      el.textContent = m[2];
    } else if (m[3] !== undefined) {
      el = document.createElement('em');
      el.textContent = m[3];
    } else if (m[4] !== undefined) {
      el = mdLink(m[5], m[4]);
    } else {
      el = mdLink(m[6], m[6]);
    }
    out.push(el);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}

// Строки одного абзаца — через <br>, как человек их и набирал.
function mdParagraph(lines) {
  const p = document.createElement('p');
  lines.forEach((line, i) => {
    if (i) p.append(document.createElement('br'));
    p.append(...mdInline(line));
  });
  return p;
}

const MD_BULLET = /^\s*[-*•]\s+(.*)$/;
const MD_NUMBER = /^\s*\d+[.)]\s+(.*)$/;
const MD_HEADING = /^#{1,3}\s+(.*)$/;

function renderMarkdown(text) {
  const root = document.createDocumentFragment();
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  let paragraph = [];
  const flush = () => {
    if (paragraph.length) root.append(mdParagraph(paragraph));
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      flush();
      const code = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith('```'); i++) code.push(lines[i]);
      const pre = document.createElement('pre');
      pre.append(Object.assign(document.createElement('code'), { textContent: code.join('\n') }));
      root.append(pre);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = MD_HEADING.exec(line);
    if (heading) {
      flush();
      const h = document.createElement('h4');
      h.append(...mdInline(heading[1]));
      root.append(h);
      continue;
    }
    const listRe = MD_BULLET.test(line) ? MD_BULLET : MD_NUMBER.test(line) ? MD_NUMBER : null;
    if (listRe) {
      flush();
      const list = document.createElement(listRe === MD_BULLET ? 'ul' : 'ol');
      for (; i < lines.length && listRe.test(lines[i]); i++) {
        const li = document.createElement('li');
        li.append(...mdInline(listRe.exec(lines[i])[1]));
        list.append(li);
      }
      i--;
      root.append(list);
      continue;
    }
    paragraph.push(line);
  }
  flush();
  return root;
}

// Текст без разметки — для короткого описания на карточке.
function markdownToPlain(text) {
  return String(text || '')
    .replace(/```/g, '')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/\*([^*\s][^*\n]*)\*/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^#{1,3}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '• ');
}
