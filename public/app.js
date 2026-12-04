'use strict';

const state = {
  user: null,
  stats: null,
  filter: 'all',
  flash: null,
  seq: 0,
  login: { mode: 'password', stage: 'request', email: '', notice: '', dev: false },
  guides: null,
  emailPending: ''
};

const app = document.getElementById('app');
const dialogRoot = document.getElementById('dialog-root');

const STATUS_TEXT = {
  accepted: 'принято',
  submitted: 'на проверке',
  returned: 'на доработку',
  overdue: 'просрочено',
  soon: 'скоро срок',
  open: 'не сдано'
};

function gradeBadge(sub) {
  if (!sub || typeof sub.grade !== 'number') return '';
  return `<span class="grade grade--${sub.grade}" title="Оценка">${sub.grade}</span>`;
}

function gradeSelect(current) {
  const values = [5, 4, 3, 2, 1];
  return `<select class="input" name="grade"><option value="">без оценки</option>${values
    .map((g) => `<option value="${g}"${current === g ? ' selected' : ''}>${g}</option>`)
    .join('')}</select>`;
}

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

function fmtDate(iso, withTime) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const opts = { day: 'numeric', month: 'short' };
  if (withTime) {
    opts.hour = '2-digit';
    opts.minute = '2-digit';
  }
  return d.toLocaleString('ru-RU', opts).replace(/\./g, '').replace(',', ',');
}

function plural(n, one, few, many) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return one;
  if (n10 >= 2 && n10 <= 4 && (n100 < 10 || n100 >= 20)) return few;
  return many;
}

function fmtSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
  return `${(bytes / 1048576).toFixed(1).replace('.', ',')} МБ`;
}

function statusOf(task) {
  if (task.submission) return task.submission.status;
  if (!task.due) return 'open';
  const due = new Date(task.due).getTime();
  const now = Date.now();
  if (due < now) return 'overdue';
  if (due - now < 3 * 86400000) return 'soon';
  return 'open';
}

function lessonStatus(lesson) {
  const statuses = ['classwork', 'homework'].map((type) => statusOf(lesson.tasks[type] || {}));
  if (statuses.every((s) => s === 'accepted')) return 'accepted';
  if (statuses.includes('overdue')) return 'overdue';
  if (statuses.includes('returned')) return 'returned';
  if (statuses.includes('submitted')) return 'submitted';
  if (statuses.includes('soon')) return 'soon';
  return 'open';
}

function lessonDone(lesson) {
  return ['classwork', 'homework'].every((type) => statusOf(lesson.tasks[type] || {}) === 'accepted');
}

function markSvg() {
  return `<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="2.5" y="2.5" width="27" height="27" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><rect x="9" y="9" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="16" cy="16" r="3.2" fill="#b26a3d"/><path d="M16 0v7M16 25v7M0 16h7M25 16h7" stroke="currentColor" stroke-width="2"/></svg>`;
}

async function api(url, options) {
  const opts = Object.assign({ headers: {} }, options || {});
  opts.headers['Content-Type'] = 'application/json';
  const res = await fetch(url, opts);
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) {
    const err = new Error(data.error || `Ошибка ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- вход ----------

function serialCard() {
  return `
  <div class="serialcard" aria-hidden="true">
    <div class="serialcard__top"><span class="serialcard__lamp"></span><span>Serial Monitor</span><span class="serialcard__baud">9600</span></div>
    <div class="serialcard__body">
      <div class="serialcard__line"><span class="serialcard__prompt">&gt;</span> sketch: blink.ino</div>
      <div class="serialcard__line"><span class="serialcard__prompt">&gt;</span> compile… <span class="serialcard__ok">OK</span></div>
      <div class="serialcard__line"><span class="serialcard__prompt">&gt;</span> upload… <span class="serialcard__ok">OK</span></div>
      <div class="serialcard__line">LED 13 HIGH<span class="caret"></span></div>
    </div>
  </div>`;
}

function authTabs() {
  const code = state.login.mode === 'code';
  return `
  <div class="auth-tabs" role="tablist" aria-label="Способ входа">
    <button type="button" class="auth-tab" role="tab" aria-selected="${!code}" data-action="auth-mode" data-mode="password">Пароль</button>
    <button type="button" class="auth-tab" role="tab" aria-selected="${code}" data-action="auth-mode" data-mode="code">Код из почты</button>
  </div>`;
}

function loginForm() {
  const l = state.login;
  if (l.mode === 'password') {
    return `
    <form data-form="login" autocomplete="on">
      <label class="field"><span>Логин</span><input class="input" name="username" autocomplete="username" required autofocus></label>
      <label class="field"><span>Пароль</span><input class="input" type="password" name="password" autocomplete="current-password" required></label>
      <button class="btn" type="submit">Войти</button>
      <p class="formerr" id="login-error" hidden></p>
    </form>
    <p class="caption">Логин и пароль выдаёт учитель. Свой пароль можно сменить в профиле.</p>`;
  }

  if (l.stage === 'code') {
    return `
    <form data-form="verify-code" autocomplete="off">
      <p class="auth-note auth-note--muted">Код отправлен на <b>${esc(l.email)}</b>. Он действует 10 минут.</p>
      ${l.notice ? `<p class="auth-note ${l.dev ? 'auth-note--warn' : 'auth-note--ok'}">${esc(l.notice)}</p>` : ''}
      <label class="field"><span>Код из письма</span><input class="input input--code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="000000" required autofocus></label>
      <input type="hidden" name="email" value="${esc(l.email)}">
      <button class="btn" type="submit">Войти</button>
      <div class="auth-links">
        <button type="button" class="textbtn" data-action="login-reset">Другой адрес</button>
        <button type="button" class="textbtn" data-action="resend-code">Отправить ещё раз</button>
      </div>
      <p class="formerr" id="login-error" hidden></p>
    </form>`;
  }

  return `
  <form data-form="request-code" autocomplete="on">
    <p class="caption" style="margin:0 0 14px">Пришли код на почту, которая привязана к аккаунту в профиле.</p>
    <label class="field"><span>Почта</span><input class="input" type="email" name="email" autocomplete="email" value="${esc(l.email)}" required autofocus></label>
    ${l.notice ? `<p class="auth-note ${l.dev ? 'auth-note--warn' : 'auth-note--ok'}">${esc(l.notice)}</p>` : ''}
    <button class="btn" type="submit">Получить код</button>
    <p class="formerr" id="login-error" hidden></p>
  </form>
  <p class="caption">Если почта ещё не привязана — войди по паролю и добавь её в профиле.</p>`;
}

function loginView() {
  return `
  <div class="login">
    <section class="login__board">
      <div class="login__top">${markSvg()}<span>Ардуино-класс</span></div>
      <div>
        <h1>Плата, провод, код.</h1>
        <p class="login__lead">Домашний курс по Arduino UNO R3: тридцать видеоуроков, от первого мигающего светодиода до собственной метеостанции.</p>
      </div>
      <dl class="login__facts">
        <div class="fact"><dt>30</dt><dd>видеоуроков</dd></div>
        <div class="fact"><dt>60</dt><dd>заданий со сроком</dd></div>
        <div class="fact"><dt>7</dt><dd>гайдов и видео по коду</dd></div>
      </dl>
    </section>
    <section class="login__panel">
      <div class="login__inner">
        ${serialCard()}
        <h2>Вход</h2>
        ${authTabs()}
        ${loginForm()}
      </div>
    </section>
  </div>`;
}

// ---------- каркас ----------

function shell(route) {
  const teacher = state.user.role === 'teacher';
  const active = route.name === 'lesson' ? 'lessons' : route.name === 'guide' ? 'guides' : route.name;
  const links = [
    ['lessons', 'Уроки'],
    ['guides', 'Гайды'],
    ['downloads', 'Скачать'],
    ['help', 'Помощь']
  ];
  if (teacher) links.push(['teacher', 'Кабинет']);

  return `
  <header class="topbar">
    <div class="wrap">
      <a class="brand" href="#/lessons">${markSvg()}<span>Ардуино-класс</span></a>
      <nav class="mainnav">
        ${links.map(([key, label]) => `<a href="#/${key}"${active === key ? ' aria-current="page"' : ''}>${label}</a>`).join('')}
      </nav>
      <div class="userbox">
        <span class="userbox__name">${esc(state.user.displayName)}</span>
        <span class="userbox__role">${teacher ? 'учитель' : 'ученик'}</span>
        <button class="linkbtn" data-action="profile">Профиль</button>
        <button class="linkbtn" data-action="logout">Выйти</button>
      </div>
    </div>
  </header>
  <main class="page"><div class="wrap" id="main"><p class="loading">Загружаю…</p></div></main>
  <footer class="footer"><div class="wrap"><span>Ардуино-класс · курс Arduino UNO R3</span><span>Учебный проект для своих</span></div></footer>`;
}

function flashHtml(flash) {
  if (!flash) return '';
  return `<div class="flash${flash.kind === 'error' ? ' flash--error' : ''}">${esc(flash.text)}</div>`;
}

// ---------- уроки ----------

function dueCell(label, task) {
  const status = statusOf(task);
  const cls = status === 'overdue' ? ' duecell--late' : status === 'soon' ? ' duecell--soon' : '';
  return `<span class="duecell${cls}"><span>${label}</span><span class="date">${fmtDate(task.due)}</span></span>`;
}

function ledbarHtml(lessons) {
  return lessons.map((lesson) => {
    const status = lessonStatus(lesson);
    const label = `${lesson.n}. ${lesson.title} — ${STATUS_TEXT[status]}`;
    return `<a class="ledbar__seg ledbar__seg--${status}" href="#/lesson/${lesson.n}" title="${esc(label)}" aria-label="${esc(label)}"></a>`;
  }).join('');
}

function lessonRow(lesson) {
  const status = lessonStatus(lesson);
  return `
  <a class="lesson-row" href="#/lesson/${lesson.n}">
    <span class="pin">${String(lesson.n).padStart(2, '0')}</span>
    <span>
      <span class="lesson-row__title">${esc(lesson.title)}</span>
      <span class="lesson-row__summary">${esc(lesson.summary)}</span>
    </span>
    <span class="lesson-row__dues">
      ${dueCell('классная', lesson.tasks.classwork)}
      ${dueCell('домашняя', lesson.tasks.homework)}
    </span>
    <span class="led led--${status}" title="${STATUS_TEXT[status]}" aria-label="${STATUS_TEXT[status]}"></span>
  </a>`;
}

async function lessonsView() {
  const data = await api('/api/catalog');
  state.stats = data.stats;
  const stats = data.stats;
  const lessons = data.lessons;
  const filtered = lessons.filter((lesson) => {
    if (state.filter === 'todo') return !lessonDone(lesson);
    if (state.filter === 'done') return lessonDone(lesson);
    return true;
  });

  const filterButton = (key, label) =>
    `<button class="chip" data-action="filter" data-filter="${key}" aria-pressed="${state.filter === key}">${label}</button>`;

  return `
  <div class="pagehead">
    <div>
      <h1>Уроки</h1>
      <p class="sub">${state.user.role === 'teacher'
        ? 'Тридцать уроков курса. Сроки и задания можно менять на странице урока.'
        : 'Смотри видео, собирай схему и сдавай работу до срока.'}</p>
    </div>
  </div>
  <div class="overview">
    <div>
      <div class="progress__label"><span>Принято работ</span><b>${stats.accepted} из ${stats.total}</b></div>
      <div class="ledbar">${ledbarHtml(lessons)}</div>
      <div class="ledbar__hint">Светодиоды — уроки. Зелёный принят, голубой на проверке, красный просрочен. Нажми на любой.</div>
    </div>
    <dl class="counts">
      <div><dt>на проверке</dt><dd>${stats.submitted}</dd></div>
      <div><dt>просрочено</dt><dd>${stats.overdue}</dd></div>
      <div><dt>скоро срок</dt><dd>${stats.dueSoon}</dd></div>
    </dl>
  </div>
  <div class="filters">
    ${filterButton('all', 'Все')}
    ${filterButton('todo', 'Ещё не принято')}
    ${filterButton('done', 'Принято')}
  </div>
  ${filtered.length
    ? `<div class="lessons">
        <div class="lessons__head"><span></span><span>Урок</span><span>Сроки</span><span></span></div>
        ${filtered.map(lessonRow).join('')}
      </div>`
    : `<p class="empty-state">Здесь пока пусто.</p>`}`;
}

// ---------- страница урока ----------

function teacherSubmission(sub) {
  return `
  <div class="teacher-sub">
    <div class="teacher-sub__head">
      <span>${esc(sub.studentName)}</span>
      <span>${fmtDate(sub.submittedAt, true)}</span>
    </div>
    ${sub.note ? `<p>${esc(sub.note)}</p>` : ''}
    ${sub.link ? `<p><a href="${esc(sub.link)}" target="_blank" rel="noopener">${esc(sub.link)}</a></p>` : ''}
    <p><span class="badge badge--${sub.status}">${STATUS_TEXT[sub.status] || sub.status}</span> ${gradeBadge(sub)}</p>
    ${sub.comment ? `<div class="comment"><b>Комментарий учителя:</b> ${esc(sub.comment)}</div>` : ''}
    <form class="reviewform" data-form="review" data-id="${esc(sub.id)}">
      <div class="reviewgrid">
        <label class="field"><span>Оценка</span>${gradeSelect(sub.grade)}</label>
        <div class="field"><span>Комментарий к работе</span><textarea class="textarea" name="comment" rows="2">${esc(sub.comment || '')}</textarea></div>
      </div>
      <div class="actions">
        <button class="btn btn--small btn--accept" type="submit" name="status" value="accepted">Принять</button>
        <button class="btn btn--small btn--return" type="submit" name="status" value="returned">Вернуть на доработку</button>
      </div>
    </form>
  </div>`;
}

function taskCard(lesson, type, title) {
  const task = lesson.tasks[type];
  const status = statusOf(task);
  const isTeacher = state.user.role === 'teacher';
  let body = '';

  if (!isTeacher) {
    const sub = task.submission;
    const subBox = sub
      ? `<div class="submission submission--${sub.status}">
          <div class="submission__meta">Сдано ${fmtDate(sub.submittedAt, true)} · ${STATUS_TEXT[sub.status] || sub.status} ${gradeBadge(sub)}</div>
          ${sub.note ? `<p>${esc(sub.note)}</p>` : ''}
          ${sub.link ? `<p><a href="${esc(sub.link)}" target="_blank" rel="noopener">${esc(sub.link)}</a></p>` : ''}
          ${sub.comment ? `<div class="comment"><b>Учитель:</b> ${esc(sub.comment)}</div>` : ''}
        </div>`
      : '';
    const formHtml = `
      <form class="submitform" data-form="submit-task" data-lesson="${lesson.n}" data-type="${type}">
        <div class="field"><span>Что сделал</span><textarea class="textarea" name="note" placeholder="Коротко: собрал схему, всё работает">${sub ? esc(sub.note) : ''}</textarea></div>
        <div class="field"><span>Ссылка на фото или видео (не обязательно)</span><input class="input" type="url" name="link" placeholder="https://" value="${sub ? esc(sub.link || '') : ''}"></div>
        <button class="btn" type="submit">${sub ? 'Сдать заново' : 'Сдать работу'}</button>
      </form>`;
    body = sub ? `${subBox}<details><summary>Сдать заново</summary>${formHtml}</details>` : formHtml;
  } else {
    const subs = task.submissions || [];
    body = `${subs.length ? subs.map(teacherSubmission).join('') : '<p class="empty-state">Пока никто не сдал.</p>'}
      <details open>
        <summary>Редактировать задание и срок</summary>
        <form data-form="save-task" data-lesson="${lesson.n}" data-type="${type}">
          <div class="field"><span>Текст задания</span><textarea class="textarea" name="text">${esc(task.text)}</textarea></div>
          <label class="field"><span>Срок сдачи</span><input class="input" type="datetime-local" name="due" value="${task.due ? esc(task.due) : ''}"></label>
          <div class="actions">
            <button class="btn btn--small" type="submit">Сохранить</button>
            <button class="btn btn--small btn--ghost" type="button" data-action="clear-due">Убрать срок</button>
          </div>
        </form>
      </details>`;
  }

  return `
  <article class="task task--${type}">
    <div class="task__head">
      <h2>${title}</h2>
      <span class="badge badge--${status}">${STATUS_TEXT[status]}</span>
      ${!isTeacher ? gradeBadge(task.submission) : ''}
    </div>
    <div class="task__due${status === 'overdue' ? ' is-late' : ''}"><b>Срок:</b> ${task.due ? fmtDate(task.due, true) : 'не назначен'}</div>
    <p class="task__text">${esc(task.text)}</p>
    ${body}
  </article>`;
}

function materialsPanel(lesson) {
  const hasParts = lesson.parts && lesson.parts.length;
  const hasFiles = lesson.extras && lesson.extras.length;
  if (!hasParts && !hasFiles) return '';
  return `
  <section class="panel">
    <h2>Что понадобится</h2>
    ${hasParts ? `<ul class="parts">${lesson.parts.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : '<p class="sub">Детали указаны в видео.</p>'}
    ${hasFiles ? `<h3>Файлы урока</h3><ul class="filelist">${lesson.extras.map((f) => `<li><a href="${esc(f.url)}">${esc(f.name)}</a><span class="size">${fmtSize(f.size)}</span></li>`).join('')}</ul>` : ''}
  </section>`;
}

async function lessonView(n) {
  const data = await api(`/api/lessons/${n}`);
  const lesson = data.lesson;
  const shots = [];
  if (lesson.scheme) shots.push({ src: lesson.scheme, caption: 'Схема подключения' });
  (lesson.photos || []).forEach((src, i) => shots.push({ src, caption: lesson.photos.length > 1 ? `Фото сборки ${i + 1}` : 'Фото сборки' }));

  return `
  <a class="backlink" href="#/lessons">← Все уроки</a>
  <div class="lesson-head">
    <span class="pin">${String(lesson.n).padStart(2, '0')}</span>
    <div>
      <h1>${esc(lesson.title)}</h1>
      <p class="sub">${esc(lesson.summary)}</p>
    </div>
  </div>
  ${lesson.video
    ? `<div class="video-frame"><video controls preload="metadata" data-lesson="${lesson.n}"${lesson.photo ? ` poster="${esc(lesson.photo)}"` : ''} src="${esc(lesson.video)}"></video></div>`
    : `<div class="video-frame"><div class="video-missing">Видео к этому уроку не найдено в папке курса.</div></div>`}
  <p class="video-note">Клип короткий: он показывает результат. Пошаговая сборка, объяснение кода и новые видеоуроки — в разделе <a href="#/guides">«Гайды»</a>.</p>
  ${shots.length
    ? `<div class="shots">${shots.map((s) => `<figure class="shot"><a href="${esc(s.src)}" target="_blank" rel="noopener"><img src="${esc(s.src)}" alt="${esc(s.caption)}" loading="lazy"></a><figcaption>${esc(s.caption)}</figcaption></figure>`).join('')}</div>`
    : ''}
  ${materialsPanel(lesson)}
  <div class="tasks">
    ${taskCard(lesson, 'classwork', 'Классная работа')}
    ${taskCard(lesson, 'homework', 'Домашнее задание')}
  </div>`;
}

// ---------- гайды и видео ----------

async function guidesData() {
  if (!state.guides) state.guides = await api('/api/guides');
  return state.guides;
}

function codeBlock(code) {
  return `<div class="codeblock"><button class="copybtn" type="button" data-action="copy-code">Скопировать</button><pre><code>${esc(code)}</code></pre></div>`;
}

function videoCard(video) {
  return `
  <article class="videocard">
    <div class="video-embed video-embed--facade" data-video-id="${esc(video.id)}" data-video-title="${esc(video.title)}">
      <img src="https://i.ytimg.com/vi/${encodeURIComponent(video.id)}/hqdefault.jpg" alt="" loading="lazy">
      <button class="video-play" type="button" data-action="play-video" aria-label="Смотреть: ${esc(video.title)}"><span></span></button>
    </div>
    <h4>${esc(video.title)}</h4>
    <p class="videocard__meta">${esc(video.author)}</p>
    <div class="videocard__links">
      ${video.lesson ? `<a href="#/lesson/${video.lesson}">Урок ${video.lesson}: ${esc(video.lessonTitle || '')}</a>` : ''}
      <a href="https://www.youtube.com/watch?v=${encodeURIComponent(video.id)}" target="_blank" rel="noopener">Открыть на YouTube</a>
    </div>
  </article>`;
}

async function guidesView() {
  const data = await guidesData();
  const videoCount = data.videos.reduce((sum, group) => sum + group.videos.length, 0);
  return `
  <div class="pagehead">
    <div>
      <h1>Гайды</h1>
      <p class="sub">Видеоуроки по программированию и текстовые разборы: где писать код, как загрузить скетч и собрать схему. ${videoCount} видео и ${data.guides.length} гайдов.</p>
    </div>
  </div>
  <section class="videogroups">
    <h2 class="section-title">Видеоуроки по коду</h2>
    <p class="sub">Подобраны под темы курса. Видео открываются с YouTube, нужен интернет. Ссылка «Урок» ведёт к заданию на сайте.</p>
    ${data.videos.map((group) => `
      <div class="videogroup">
        <h3>${esc(group.title)}</h3>
        <p class="videogroup__note">${esc(group.note)}</p>
        <div class="videogrid">${group.videos.map(videoCard).join('')}</div>
      </div>`).join('')}
  </section>
  <section class="guides-section">
    <h2 class="section-title">Текстовые гайды</h2>
    <p class="sub">Шаг за шагом, с кодом и картинками из твоих уроков.</p>
    <div class="guidegrid">
      ${data.guides.map((guide, i) => `
        <a class="guidecard" href="#/guide/${encodeURIComponent(guide.slug)}">
          <span class="guidecard__num">${String(i + 1).padStart(2, '0')}</span>
          <span class="guidecard__body">
            <span class="guidecard__title">${esc(guide.title)}</span>
            <span class="guidecard__summary">${esc(guide.summary)}</span>
            <span class="guidecard__meta">${esc(guide.level)} · ${guide.steps.length} шагов</span>
          </span>
        </a>`).join('')}
    </div>
  </section>`;
}

async function guideView(slug) {
  const data = await guidesData();
  const index = data.guides.findIndex((g) => g.slug === slug);
  const guide = data.guides[index];
  if (!guide) return '<p class="error-text">Гайд не найден.</p>';
  const images = (guide.images || []).filter((img) => img.url);

  return `
  <a class="backlink" href="#/guides">← Все гайды</a>
  <div class="lesson-head">
    <span class="pin">${String(index + 1).padStart(2, '0')}</span>
    <div>
      <h1>${esc(guide.title)}</h1>
      <p class="sub">${esc(guide.summary)}</p>
    </div>
  </div>
  <div class="guide-layout">
    <div class="guide-steps">
      ${guide.steps.map((step, i) => `
        <section class="guide-step">
          <h2><span class="pin pin--small">${i + 1}</span>${esc(step.title)}</h2>
          <p>${esc(step.body)}</p>
          ${step.code ? codeBlock(step.code) : ''}
        </section>`).join('')}
    </div>
    <aside class="guide-aside">
      ${images.map((img) => `<figure class="shot"><a href="${esc(img.url)}" target="_blank" rel="noopener"><img src="${esc(img.url)}" alt="${esc(img.caption)}" loading="lazy"></a><figcaption>${esc(img.caption)}</figcaption></figure>`).join('')}
      ${guide.tip ? `<div class="note"><b>Совет.</b> ${esc(guide.tip)}</div>` : ''}
      ${guide.lesson ? `<a class="btn btn--small" href="#/lesson/${guide.lesson}">Открыть урок ${guide.lesson}</a>` : ''}
    </aside>
  </div>`;
}

// ---------- скачивание и настройка ----------

const SETUP_STEPS = [
  'Установи Arduino IDE. Для Windows 10 и 11 бери версию 2.3.10, для Windows 7 и 8 — 1.8.19. При установке разреши установку драйверов.',
  'Если плата-клон с чипом CH340, поставь драйвер CH340 и перезагрузи компьютер.',
  'Подключи плату кабелем USB-B. В Диспетчере устройств Windows появится новый порт COM.',
  'В Arduino IDE открой Tools → Board → Arduino AVR Boards → Arduino Uno.',
  'В Tools → Port выбери тот COM-порт, который появился после подключения.',
  'Проверь связь: File → Examples → 01.Basics → Blink, затем Upload. Встроенный светодиод L должен мигать.',
  'Для уроков с датчиками поставь библиотеки: Sketch → Include Library → Add .ZIP Library… и выбери архив из блока ниже.'
];

const GROUP_INTRO = {
  'Среда разработки': 'Установщики Arduino IDE из набора. Ставь один — по версии Windows.',
  'Драйверы': 'Нужны, только если компьютер не видит плату и не появляется порт COM.',
  'Библиотеки': 'Добавляются через Sketch → Include Library → Add .ZIP Library…',
  'Документация': 'Инструкция к набору и справочник по функциям Arduino.',
  'Скетчи уроков': 'Готовый код уроков из репозитория курса. Можно открыть в IDE или взять за основу.'
};

function downloadGroup(group) {
  return `
  <section class="dl-section">
    <h2>${esc(group.title)}</h2>
    <p>${esc(GROUP_INTRO[group.title] || '')}</p>
    <div class="dlgrid">
      ${group.items.map((item) => `
        <div class="dlitem">
          <div>
            <div class="dlitem__title">${esc(item.title)}</div>
            <div class="dlitem__meta">${item.note ? `<span>${esc(item.note)}</span>` : ''}<span class="size">${fmtSize(item.size)}</span></div>
          </div>
          <a class="btn btn--small" href="${esc(item.url)}">Скачать</a>
        </div>`).join('')}
    </div>
  </section>`;
}

async function downloadsView() {
  const data = await api('/api/downloads');
  return `
  <div class="pagehead">
    <div>
      <h1>Скачать и настроить</h1>
      <p class="sub">Всё для первого запуска: Arduino IDE, драйверы, библиотеки и готовые скетчи. Файлы берутся прямо из папки курса.</p>
    </div>
  </div>
  <div class="dl-layout">
    <div>
      <section class="dl-section" id="setup">
        <h2>Первый запуск</h2>
        <p>Сначала плата и компьютер должны подружиться. Это занимает минут пятнадцать.</p>
        <ol class="steps">${SETUP_STEPS.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
        <div class="note note--safety">Собирай и меняй схему только при отключённом USB. Светодиод всегда через резистор, питание не замыкай на землю.</div>
        <h3>Если что-то не работает</h3>
        <details class="problem"><summary>В Arduino IDE нет порта COM</summary><p>Проверь кабель: некоторые кабели только заряжают и не передают данные. Попробуй другой USB-порт. Для плат-клонов поставь драйвер CH340 и перезагрузи компьютер. Посмотреть, что видит система, можно в Диспетчере устройств.</p></details>
        <details class="problem"><summary>Ошибка stk500_recv(): programmer is not responding</summary><p>Обычно выбран не тот порт или не та плата. Проверь Tools → Board и Tools → Port. Закрой Serial Monitor и Serial Plotter перед загрузкой: они занимают порт.</p></details>
        <details class="problem"><summary>При компиляции не найдена библиотека</summary><p>Установи нужный ZIP из блока «Библиотеки» через Sketch → Include Library → Add .ZIP Library… После установки перезапусти Arduino IDE.</p></details>
        <details class="problem"><summary>Плата нагревается или пахнет</summary><p>Сразу отключи USB. Проверь, не соединены ли 5V и GND напрямую, и не перепутана ли полярность светодиода или модуля.</p></details>
      </section>
      ${data.groups.map(downloadGroup).join('')}
    </div>
    <aside class="dl-aside">
      <h2>Короткий чек-лист</h2>
      <ol>
        <li>Поставить Arduino IDE</li>
        <li>Поставить драйвер CH340, если нужно</li>
        <li>Подключить плату и найти COM-порт</li>
        <li>Выбрать плату Arduino Uno</li>
        <li>Загрузить Blink для проверки</li>
        <li>Добавить библиотеки для датчиков</li>
      </ol>
    </aside>
  </div>`;
}

// ---------- помощь ----------

function replyHtml(reply) {
  return `<div class="reply${reply.role === 'teacher' ? ' reply--teacher' : ''}">
    <div class="reply__meta">${esc(reply.authorName)} · ${fmtDate(reply.createdAt, true)}</div>
    <p>${esc(reply.body)}</p>
  </div>`;
}

function threadHtml(message, isTeacher) {
  return `
  <article class="thread">
    <h3>${esc(message.subject)}</h3>
    <div class="thread__meta">
      <span>${fmtDate(message.createdAt, true)}</span>
      ${isTeacher ? `<span>${esc(message.authorName)}</span>` : ''}
    </div>
    <p class="thread__body">${esc(message.body)}</p>
    ${message.replies && message.replies.length ? `<div class="replies">${message.replies.map(replyHtml).join('')}</div>` : ''}
    <form class="replyform" data-form="reply" data-id="${esc(message.id)}">
      <div class="field"><span>Ответ</span><textarea class="textarea" name="body" rows="2" placeholder="Написать ответ"></textarea></div>
      <button class="btn btn--small" type="submit">Ответить</button>
    </form>
  </article>`;
}

async function helpView() {
  const data = await api('/api/messages');
  const isTeacher = state.user.role === 'teacher';
  const threads = data.messages;

  if (isTeacher) {
    return `
    <div class="pagehead">
      <div>
        <h1>Обращения</h1>
        <p class="sub">Вопросы ученика. Ответ появится здесь же, ученик увидит его на вкладке «Помощь».</p>
      </div>
    </div>
    ${threads.length ? `<div class="threads">${threads.map((m) => threadHtml(m, true)).join('')}</div>` : '<p class="empty-state">Обращений пока нет.</p>'}`;
  }

  return `
  <div class="pagehead">
    <div>
      <h1>Помощь</h1>
      <p class="sub">Не получается схема, не грузится скетч или непонятно задание — напиши учителю. Ответ придёт сюда.</p>
    </div>
  </div>
  <div class="help-layout">
    <form class="help-form" data-form="message">
      <h2>Написать учителю</h2>
      <label class="field"><span>Тема</span><input class="input" name="subject" maxlength="120" required placeholder="Например: не мигает светодиод"></label>
      <label class="field"><span>Сообщение</span><textarea class="textarea" name="body" maxlength="2000" required placeholder="Что делал, что произошло, какой текст ошибки"></textarea></label>
      <button class="btn" type="submit">Отправить</button>
    </form>
    <div>
      <h2 class="sub" style="margin:0 0 6px">Мои обращения</h2>
      ${threads.length ? `<div class="threads">${threads.map((m) => threadHtml(m, false)).join('')}</div>` : '<p class="empty-state">Ты ещё не писал учителю.</p>'}
    </div>
  </div>`;
}

// ---------- кабинет учителя ----------

function queueItem(sub) {
  return `
  <article class="queue-item">
    <div class="queue-item__head">
      <h3><a href="#/lesson/${sub.lesson}">${esc(sub.lessonTitle)}</a></h3>
      <span class="queue-item__meta">${sub.type === 'homework' ? 'домашняя' : 'классная'} · ${esc(sub.studentName)} · ${fmtDate(sub.submittedAt, true)}</span>
    </div>
    ${sub.note ? `<p class="queue-item__note">${esc(sub.note)}</p>` : ''}
    ${sub.link ? `<p class="queue-item__note"><a href="${esc(sub.link)}" target="_blank" rel="noopener">${esc(sub.link)}</a></p>` : ''}
    <form class="reviewform" data-form="review" data-id="${esc(sub.id)}">
      <div class="reviewgrid">
        <label class="field"><span>Оценка</span>${gradeSelect(sub.grade)}</label>
        <div class="field"><span>Комментарий</span><textarea class="textarea" name="comment" rows="2" placeholder="Что получилось, что поправить">${esc(sub.comment || '')}</textarea></div>
      </div>
      <div class="actions">
        <button class="btn btn--small btn--accept" type="submit" name="status" value="accepted">Принять</button>
        <button class="btn btn--small btn--return" type="submit" name="status" value="returned">Вернуть на доработку</button>
      </div>
    </form>
  </article>`;
}

function typeLabel(type) {
  return type === 'homework' ? 'домашняя' : 'классная';
}

async function teacherView() {
  if (state.user.role !== 'teacher') return '<p class="error-text">Раздел доступен только учителю.</p>';
  const [data, catalog] = await Promise.all([api('/api/teacher/overview'), api('/api/catalog')]);
  state.stats = data.stats;
  const stats = data.stats;
  const student = data.student || {};
  const submissions = data.submissions || [];
  const pending = submissions.filter((s) => s.status === 'submitted');
  const views = data.views || [];

  const gradeRows = submissions
    .map((s) => `<tr>
      <td><a href="#/lesson/${s.lesson}">${esc(s.lessonTitle)}</a></td>
      <td>${typeLabel(s.type)}</td>
      <td>${typeof s.grade === 'number' ? gradeBadge(s) : '—'}</td>
      <td><span class="badge badge--${s.status}">${STATUS_TEXT[s.status] || s.status}</span></td>
      <td class="mono">${fmtDate(s.submittedAt, true)}</td>
      <td class="mono">${fmtDate(s.reviewedAt, true)}</td>
    </tr>`)
    .join('');

  const viewRows = views
    .map((v) => `<tr>
      <td><a href="#/lesson/${v.lesson}">${esc(v.lessonTitle)}</a></td>
      <td class="mono">${fmtDate(v.firstViewedAt, true)}</td>
      <td class="mono">${fmtDate(v.lastViewedAt, true)}</td>
      <td class="mono">${v.views}</td>
      <td class="mono">${v.videoDuration ? `${v.watchedPercent}% · ${v.videoPlays} зап.` : 'не смотрел'}</td>
    </tr>`)
    .join('');

  return `
  <div class="pagehead">
    <div>
      <h1>Кабинет учителя</h1>
      <p class="sub">Работы ученика, оценки и активность: когда был в сети и какие уроки открывал.</p>
    </div>
  </div>
  <div class="stats">
    <div class="stat"><dt>Ждут проверки</dt><dd>${pending.length}</dd></div>
    <div class="stat"><dt>Средняя оценка</dt><dd>${data.gradeAverage === null ? '—' : data.gradeAverage}<span class="stat__small">${data.gradedCount ? `${data.gradedCount} ${plural(data.gradedCount, 'работа', 'работы', 'работ')} с оценкой` : 'нет оценок'}</span></dd></div>
    <div class="stat"><dt>Просмотрено уроков</dt><dd>${data.viewedLessons}<span class="stat__small">из ${data.totalLessons}</span></dd></div>
    <div class="stat"><dt>Принято работ</dt><dd>${stats.accepted}<span class="stat__small">из ${stats.total}</span></dd></div>
  </div>

  <div class="panel activity">
    <h2>Активность ученика</h2>
    <div class="activity__row">
      <span class="activity__item"><span class="activity__label">Был в сети</span><b>${student.lastSeenAt ? fmtDate(student.lastSeenAt, true) : 'ещё не заходил'}</b></span>
      <span class="activity__item"><span class="activity__label">Последний вход</span><b>${student.lastLoginAt ? fmtDate(student.lastLoginAt, true) : '—'}</b></span>
      <span class="activity__item"><span class="activity__label">Почта</span><b>${student.email ? esc(student.email) : 'не привязана'}</b></span>
    </div>
    <h3>Просмотр уроков</h3>
    ${views.length
      ? `<div class="table-wrap"><table class="table"><thead><tr><th>Урок</th><th>Первый просмотр</th><th>Последний</th><th>Открытий</th><th>Видео</th></tr></thead><tbody>${viewRows}</tbody></table></div>`
      : '<p class="empty-state">Ученик ещё не открывал уроки.</p>'}
  </div>

  <details class="deadlines">
    <summary>Сроки сдачи: проставить или изменить</summary>
    <p class="sub" style="margin:10px 0 14px">Оставь поле пустым, если срок не нужен. Нажми «Сохранить сроки» — изменения применятся сразу ко всем урокам.</p>
    <form data-form="deadlines">
      <div class="table-wrap">
        <table class="table table--deadlines">
          <thead><tr><th>Урок</th><th>Классная работа</th><th>Домашнее задание</th></tr></thead>
          <tbody>
            ${catalog.lessons.map((l) => `<tr>
              <td><a href="#/lesson/${l.n}">${l.n}. ${esc(l.title)}</a></td>
              <td><input class="input input--date" type="datetime-local" name="cw-${l.n}" value="${l.tasks.classwork.due ? esc(l.tasks.classwork.due) : ''}"></td>
              <td><input class="input input--date" type="datetime-local" name="hw-${l.n}" value="${l.tasks.homework.due ? esc(l.tasks.homework.due) : ''}"></td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
      <div class="actions"><button class="btn" type="submit">Сохранить сроки</button></div>
    </form>
  </details>

  <h2 class="section-title">На проверке</h2>
  ${pending.length ? `<div class="queue">${pending.map(queueItem).join('')}</div>` : '<p class="queue-empty">Всё проверено. Новые работы появятся здесь.</p>'}

  <h2 class="section-title">Сводка оценок</h2>
  ${submissions.length
    ? `<div class="table-wrap"><table class="table"><thead><tr><th>Урок</th><th>Работа</th><th>Оценка</th><th>Статус</th><th>Прислано</th><th>Проверено</th></tr></thead><tbody>${gradeRows}</tbody></table></div>`
    : '<p class="empty-state">Пока нет ни одной сдачи.</p>'}
  <p class="sub" style="margin-top:22px">Обращения ученика — на вкладке <a href="#/help" style="color:var(--teal)">Помощь</a>.</p>`;
}

// ---------- профиль ----------

function openProfile() {
  const u = state.user;
  const emailState = u.email
    ? `<b>${esc(u.email)}</b> <span class="badge badge--accepted">подтверждена</span>`
    : '<b>не привязана</b>';
  dialogRoot.innerHTML = `
  <dialog class="profile">
    <div class="dialog__head">
      <h2>Профиль</h2>
      <button class="dialog__close" type="button" data-action="close-profile" aria-label="Закрыть">×</button>
    </div>
    <div class="dialog__body">
      <form data-form="profile" id="profile-form">
        <label class="field"><span>Имя</span><input class="input" name="displayName" value="${esc(u.displayName)}" maxlength="40" required></label>
        <label class="field"><span>Логин</span><input class="input" value="${esc(u.username)}" disabled></label>
        <hr class="rule">
        <p class="caption">Смена пароля — по желанию.</p>
        <label class="field"><span>Текущий пароль</span><input class="input" type="password" name="currentPassword" autocomplete="current-password"></label>
        <label class="field"><span>Новый пароль</span><input class="input" type="password" name="newPassword" autocomplete="new-password" minlength="6"></label>
        <p class="formerr" id="profile-error" hidden></p>
      </form>
      <hr class="rule">
      <div class="mailbox">
        <h3>Почта для входа по коду</h3>
        <p class="mailstate">${emailState}</p>
        <form data-form="email-request">
          <div class="formrow">
            <label class="field"><span>${u.email ? 'Новая почта' : 'Почта'}</span><input class="input" type="email" name="email" value="${u.email ? esc(u.email) : ''}" placeholder="name@example.com" required></label>
            <button class="btn btn--small" type="submit">Прислать код</button>
          </div>
        </form>
        <div id="email-confirm" hidden>
          <p class="auth-note auth-note--muted" id="email-note"></p>
          <form data-form="email-confirm">
            <div class="formrow">
              <label class="field"><span>Код из письма</span><input class="input input--code" name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required></label>
              <button class="btn btn--small" type="submit">Подтвердить</button>
            </div>
          </form>
        </div>
        <p class="formerr" id="email-error" hidden></p>
        <p class="caption">Код действует 10 минут. Вход по этому адресу включится сразу после подтверждения.</p>
      </div>
    </div>
    <div class="dialog__foot">
      <button class="btn btn--ghost" type="button" data-action="close-profile">Отмена</button>
      <button class="btn" type="submit" form="profile-form">Сохранить</button>
    </div>
  </dialog>`;
  dialogRoot.querySelector('dialog').showModal();
}

function closeProfile() {
  const dlg = dialogRoot.querySelector('dialog');
  if (dlg) dlg.close();
  dialogRoot.innerHTML = '';
}

// ---------- рендер и маршруты ----------

function parseRoute() {
  const hash = (location.hash || '').replace(/^#/, '');
  const parts = hash.split('/').filter(Boolean);
  if (!parts.length) return { name: 'lessons' };
  if (parts[0] === 'lesson') return { name: 'lesson', n: Number(parts[1]) };
  if (parts[0] === 'guide') return { name: 'guide', slug: decodeURIComponent(parts[1] || '') };
  if (['lessons', 'guides', 'downloads', 'help', 'teacher', 'login'].includes(parts[0])) return { name: parts[0] };
  return { name: 'lessons' };
}

async function render() {
  const seq = ++state.seq;

  if (!state.user) {
    app.innerHTML = loginView();
    document.title = 'Вход · Ардуино-класс';
    return;
  }

  const route = parseRoute();
  if (route.name === 'login') {
    location.hash = '#/lessons';
    return;
  }

  const flash = state.flash;
  state.flash = null;
  app.innerHTML = shell(route);
  const main = document.getElementById('main');

  const titles = {
    lessons: 'Уроки',
    lesson: 'Урок',
    guides: 'Гайды',
    guide: 'Гайд',
    downloads: 'Скачать',
    help: 'Помощь',
    teacher: 'Кабинет учителя'
  };
  document.title = `${titles[route.name] || 'Ардуино-класс'} · Ардуино-класс`;

  try {
    let html;
    if (route.name === 'lessons') html = await lessonsView();
    else if (route.name === 'lesson') html = await lessonView(route.n);
    else if (route.name === 'guides') html = await guidesView();
    else if (route.name === 'guide') html = await guideView(route.slug);
    else if (route.name === 'downloads') html = await downloadsView();
    else if (route.name === 'help') html = await helpView();
    else if (route.name === 'teacher') html = await teacherView();
    else html = '<p class="error-text">Страница не найдена.</p>';

    if (seq !== state.seq) return;
    main.innerHTML = flashHtml(flash) + html;
    main.classList.add('page-in');
    if (route.name === 'lesson') trackLesson(route.n);
  } catch (err) {
    if (seq !== state.seq) return;
    if (err.status === 401) {
      state.user = null;
      app.innerHTML = loginView();
      const box = document.getElementById('login-error');
      if (box) {
        box.hidden = false;
        box.textContent = 'Сессия закончилась. Войди снова.';
      }
      return;
    }
    main.innerHTML = flashHtml(flash) + `<p class="error-text">${esc(err.message)}</p>`;
  }
}

function reload(flash) {
  state.flash = flash || null;
  render();
}

// ---------- события ----------

document.addEventListener('submit', async (event) => {
  const form = event.target.closest('form[data-form]');
  if (!form) return;
  event.preventDefault();
  const kind = form.dataset.form;
  const data = new FormData(form);

  try {
    if (kind === 'login') {
      const btn = form.querySelector('button[type="submit"]');
      const errBox = document.getElementById('login-error');
      btn.disabled = true;
      errBox.hidden = true;
      try {
        const res = await api('/api/login', {
          method: 'POST',
          body: JSON.stringify({ username: data.get('username'), password: data.get('password') })
        });
        state.user = res.user;
        state.stats = res.stats;
        location.hash = '#/lessons';
        await render();
      } catch (err) {
        errBox.hidden = false;
        errBox.textContent = err.message;
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (kind === 'request-code') {
      const email = String(data.get('email') || '').trim();
      try {
        const res = await api('/api/auth/code/request', {
          method: 'POST',
          body: JSON.stringify({ email })
        });
        state.login = { mode: 'code', stage: 'code', email, notice: res.message || '', dev: Boolean(res.dev) };
        return render();
      } catch (err) {
        const box = document.getElementById('login-error');
        if (box) {
          box.hidden = false;
          box.textContent = err.message;
        }
        return;
      }
    }

    if (kind === 'verify-code') {
      try {
        const res = await api('/api/auth/code/verify', {
          method: 'POST',
          body: JSON.stringify({ email: data.get('email'), code: data.get('code') })
        });
        state.user = res.user;
        state.stats = res.stats;
        state.login = { mode: 'password', stage: 'request', email: '', notice: '', dev: false };
        state.guides = null;
        location.hash = '#/lessons';
        return render();
      } catch (err) {
        const box = document.getElementById('login-error');
        if (box) {
          box.hidden = false;
          box.textContent = err.message;
        }
        return;
      }
    }

    if (kind === 'email-request') {
      const email = String(data.get('email') || '').trim();
      try {
        const res = await api('/api/profile/email/request', {
          method: 'POST',
          body: JSON.stringify({ email })
        });
        const confirmBox = document.getElementById('email-confirm');
        const note = document.getElementById('email-note');
        const errBox = document.getElementById('email-error');
        if (errBox) errBox.hidden = true;
        if (confirmBox) confirmBox.hidden = false;
        if (note) {
          note.textContent = res.message || 'Код отправлен';
          note.className = `auth-note ${res.dev ? 'auth-note--warn' : 'auth-note--ok'}`;
        }
      } catch (err) {
        const box = document.getElementById('email-error');
        if (box) {
          box.hidden = false;
          box.textContent = err.message;
        }
      }
      return;
    }

    if (kind === 'email-confirm') {
      try {
        const res = await api('/api/profile/email/confirm', {
          method: 'POST',
          body: JSON.stringify({ code: data.get('code') })
        });
        state.user = res.user;
        closeProfile();
        return reload({ text: 'Почта привязана. Теперь можно входить по коду.' });
      } catch (err) {
        const box = document.getElementById('email-error');
        if (box) {
          box.hidden = false;
          box.textContent = err.message;
        }
        return;
      }
    }

    if (kind === 'deadlines') {
      const items = [];
      form.querySelectorAll('input[type="datetime-local"]').forEach((input) => {
        const m = /^([a-z]{2})-(\d+)$/.exec(input.name);
        if (!m) return;
        items.push({
          lesson: Number(m[2]),
          type: m[1] === 'cw' ? 'classwork' : 'homework',
          due: input.value || null
        });
      });
      await api('/api/teacher/deadlines', { method: 'POST', body: JSON.stringify({ items }) });
      return reload({ text: 'Сроки сохранены.' });
    }

    if (kind === 'submit-task') {
      const lesson = Number(form.dataset.lesson);
      const type = form.dataset.type;
      await api(`/api/lessons/${lesson}/submit`, {
        method: 'POST',
        body: JSON.stringify({ type, note: data.get('note'), link: data.get('link') })
      });
      return reload({ text: 'Работа отправлена учителю.' });
    }

    if (kind === 'save-task') {
      const lesson = Number(form.dataset.lesson);
      const type = form.dataset.type;
      await api(`/api/lessons/${lesson}/tasks`, {
        method: 'PATCH',
        body: JSON.stringify({ [type]: { text: data.get('text'), due: data.get('due') } })
      });
      return reload({ text: 'Задание сохранено.' });
    }

    if (kind === 'review') {
      const status = event.submitter ? event.submitter.value : 'accepted';
      await api(`/api/submissions/${form.dataset.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, comment: data.get('comment'), grade: data.get('grade') || null })
      });
      return reload({ text: status === 'accepted' ? 'Работа принята.' : 'Работа возвращена на доработку.' });
    }

    if (kind === 'message') {
      await api('/api/messages', {
        method: 'POST',
        body: JSON.stringify({ subject: data.get('subject'), body: data.get('body') })
      });
      return reload({ text: 'Обращение отправлено.' });
    }

    if (kind === 'reply') {
      await api(`/api/messages/${form.dataset.id}/replies`, {
        method: 'POST',
        body: JSON.stringify({ body: data.get('body') })
      });
      return reload({ text: 'Ответ добавлен.' });
    }

    if (kind === 'profile') {
      const payload = { displayName: data.get('displayName') };
      if (data.get('newPassword')) {
        payload.currentPassword = data.get('currentPassword');
        payload.newPassword = data.get('newPassword');
      }
      const res = await api('/api/profile', { method: 'PATCH', body: JSON.stringify(payload) });
      state.user = res.user;
      closeProfile();
      return reload({ text: 'Профиль обновлён.' });
    }
  } catch (err) {
    if (kind === 'login') return;
    if (kind === 'profile') {
      const box = document.getElementById('profile-error');
      if (box) {
        box.hidden = false;
        box.textContent = err.message;
        return;
      }
    }
    reload({ text: err.message, kind: 'error' });
  }
});

document.addEventListener('click', async (event) => {
  const el = event.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;

  if (action === 'logout') {
    event.preventDefault();
    try {
      await api('/api/logout', { method: 'POST' });
    } catch {
      // сессии могло уже не быть — всё равно выходим
    }
    state.user = null;
    state.stats = null;
    state.filter = 'all';
    state.guides = null;
    state.login = { mode: 'password', stage: 'request', email: '', notice: '', dev: false };
    location.hash = '';
    render();
    return;
  }

  if (action === 'profile') {
    openProfile();
    return;
  }

  if (action === 'close-profile') {
    closeProfile();
    return;
  }

  if (action === 'auth-mode') {
    state.login = { mode: el.dataset.mode, stage: 'request', email: '', notice: '', dev: false };
    render();
    return;
  }

  if (action === 'login-reset') {
    state.login = { mode: 'code', stage: 'request', email: '', notice: '', dev: false };
    render();
    return;
  }

  if (action === 'resend-code') {
    try {
      const res = await api('/api/auth/code/request', {
        method: 'POST',
        body: JSON.stringify({ email: state.login.email })
      });
      state.login.notice = res.message || 'Код отправлен заново';
      state.login.dev = Boolean(res.dev);
      render();
    } catch (err) {
      const box = document.getElementById('login-error');
      if (box) {
        box.hidden = false;
        box.textContent = err.message;
      }
    }
    return;
  }

  if (action === 'play-video') {
    const box = el.closest('.video-embed');
    if (!box) return;
    const id = box.dataset.videoId;
    const title = box.dataset.videoTitle || '';
    box.classList.remove('video-embed--facade');
    box.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0" title="${esc(title)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>`;
    return;
  }

  if (action === 'copy-code') {
    const block = el.closest('.codeblock');
    const pre = block && block.querySelector('pre');
    if (!pre) return;
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(pre.innerText);
      } else {
        const area = document.createElement('textarea');
        area.value = pre.innerText;
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      }
      el.textContent = 'Скопировано';
      setTimeout(() => {
        el.textContent = 'Скопировать';
      }, 1500);
    } catch {
      el.textContent = 'Не скопировалось';
      setTimeout(() => {
        el.textContent = 'Скопировать';
      }, 1500);
    }
    return;
  }

  if (action === 'filter') {
    state.filter = el.dataset.filter;
    render();
    return;
  }

  if (action === 'clear-due') {
    const form = el.closest('form');
    const input = form && form.querySelector('input[name="due"]');
    if (input) input.value = '';
  }
});

window.addEventListener('hashchange', () => {
  window.scrollTo(0, 0);
  render();
});

// Отмечаем просмотр урока и активность у видео. Только для ученика.
function trackLesson(n) {
  if (!state.user || state.user.role !== 'student') return;
  api(`/api/lessons/${n}/viewed`, { method: 'POST' }).catch((err) => console.debug('view', err.message));
  const video = document.querySelector(`video[data-lesson="${n}"]`);
  if (!video) return;
  let lastSent = 0;
  const send = (eventName) =>
    api(`/api/lessons/${n}/video`, {
      method: 'POST',
      body: JSON.stringify({
        event: eventName,
        time: video.currentTime || 0,
        duration: Number.isFinite(video.duration) ? video.duration : 0
      })
    }).catch((err) => console.debug('video', err.message));
  video.addEventListener('play', () => send('play'));
  video.addEventListener('timeupdate', () => {
    const now = Date.now();
    if (now - lastSent > 15000) {
      lastSent = now;
      send('progress');
    }
  });
  video.addEventListener('ended', () => send('progress'));
}

function ping() {
  if (!state.user) return;
  api('/api/ping', { method: 'POST' }).catch((err) => console.debug('ping', err.message));
}

setInterval(ping, 90000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) ping();
});

(async function boot() {
  try {
    const me = await api('/api/me');
    state.user = me.user;
    state.stats = me.stats;
  } catch {
    state.user = null;
  }
  await render();
})();
