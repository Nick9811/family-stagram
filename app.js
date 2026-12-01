'use strict';

const get = (id) => document.getElementById(id);
const postList = get('posts');
const composer = get('compose');
const postDetail = get('post-detail');
const videoPlayer = get('video-player');
const upload = get('upload');
const fileInput = get('file');
const commentsSheet = get('comments-sheet');
let commentPost;
const urls = new Map();
const feedVideos = new Map();
const videoObserver = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (feedVideos.has(entry.target)) feedVideos.set(entry.target, entry.intersectionRatio);
  }
  syncFeedVideo();
}, { threshold: [0, 0.6, 0.8, 1] }) : null;
const dateLabel = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'long' });
const postTimeLabel = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'long', timeStyle: 'short' });
const sections = {
  feed: ['가족 피드', '우리 가족의 하루를 한 장씩.'],
  mine: ['내 게시물', '내가 앨범에 남긴 기억이에요.'],
};
let selectedDate = new Date();
let calendarExpanded = false;
let previewUrls = [];
let database;
const shared = window.FAMILY_BACKEND;
let posts = shared ? [] : samplePosts();
let nextWrite = Promise.resolve();

function samplePosts() {
  return [{
    id: 'picnic', author: '엄마', date: '2026-11-22T11:00:00+09:00',
    kind: 'image', src: '__PICNIC__', own: false, likes: 3, liked: false,
    caption: '한강에 돗자리 펴고 간식 먹은 날. 바람이 조금 차도 같이 나오니 좋더라.',
    comments: [{ id: 'picnic-comment', author: '아빠', body: '귤 챙겨 가길 잘했지 🍊' }],
  }];
}

function localNotice(text) {
  get('notice').textContent = text;
  get('notice').hidden = !text;
}

function openStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('family-album-preview', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('album');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Storage is blocked'));
  });
}

function readPosts() {
  return new Promise((resolve, reject) => {
    const request = database.transaction('album').objectStore('album').get('posts');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function savePosts() {
  if (!database) return;
  const snapshot = structuredClone(posts.filter((post) => post.own)
    .concat(posts.filter((post) => !post.own).map(({ src, ...post }) => post)));
  nextWrite = nextWrite.then(() => new Promise((resolve, reject) => {
    const transaction = database.transaction('album', 'readwrite');
    transaction.objectStore('album').put(snapshot, 'posts');
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
  })).catch(() => localNotice('기기에 저장하지 못했어요. 이번에 입력한 내용은 이 창에서 계속 볼 수 있어요.'));
}

function currentView() {
  const choice = location.hash.slice(1);
  if (choice.startsWith('profile/')) return 'profile';
  return Object.hasOwn(sections, choice) ? choice : 'feed';
}

function profileAuthor() {
  try {
    return decodeURIComponent(location.hash.slice('#profile/'.length));
  } catch {
    return '';
  }
}

function makeThumbnail(post) {
  const tile = document.createElement('button');
  tile.type = 'button';
  tile.className = 'post-thumbnail';
  tile.setAttribute('aria-label', (post.caption || dateLabel.format(new Date(post.date))) + ' 게시물 상세 보기');
  const media = mediaFor(post);
  tile.append(media);
  if (post.kind === 'video') {
    media.controls = false;
    media.muted = true;
    const badge = document.createElement('span');
    badge.textContent = '동영상';
    tile.append(badge);
  }
  tile.onclick = () => postDetailBody(post);
  return tile;
}

function mediaNode(kind, source, { sample = false, description = '' } = {}) {
  const media = document.createElement(kind === 'video' ? 'video' : 'img');
  if (kind === 'video') {
    media.controls = true;
    media.playsInline = true;
    media.preload = 'metadata';
  } else {
    media.alt = description || '앨범 사진';
    media.classList.toggle('sample', sample);
  }
  if (source) media.src = source;
  media.addEventListener('error', () => {
    const fallback = document.createElement('p');
    fallback.className = 'empty';
    fallback.textContent = '이 브라우저에서 이 파일 형식을 열 수 없어요. 사진은 JPG, 동영상은 MP4를 사용해 보세요.';
    media.replaceWith(fallback);
  }, { once: true });
  return media;
}

function mediaFor(post, item = post.mediaItems?.[0] || post, index = 0) {
  const key = post.id + ':' + index;
  if (item.blob && !urls.has(key)) urls.set(key, URL.createObjectURL(item.blob));
  const media = mediaNode(item.kind, item.src || urls.get(key), {
    sample: !post.own, description: post.caption,
  });
  if (shared && item.mediaPath) {
    shared.media(item.mediaPath).then((url) => {
      media.src = url;
      if (feedVideos.has(media)) syncFeedVideo();
    })
      .catch(() => localNotice('사진이나 영상을 불러오지 못했어요. 새로고침해 주세요.'));
  }
  return media;
}

function setAvatar(container, name, path) {
  container.dataset.avatarPath = path || '';
  container.textContent = name[0] || '?';
  if (!shared || !path) return;
  shared.avatar(path).then((url) => {
    const img = document.createElement('img');
    img.alt = '';
    img.src = url;
    img.onload = () => {
      if (container.dataset.avatarPath === path) container.replaceChildren(img);
    };
  }).catch(() => {});
}

function syncFeedVideo() {
  let active;
  let bestRatio = 0.59;
  if (!document.hidden && !composer.open && !postDetail.open && !videoPlayer.open && !commentsSheet.open) {
    for (const [video, ratio] of feedVideos) {
      if (ratio > bestRatio) {
        active = video;
        bestRatio = ratio;
      }
    }
  }
  for (const video of feedVideos.keys()) {
    if (video !== active && !video.paused) video.pause();
  }
  if (active?.paused) active.play().catch(() => {});
}

function openVideo(post, inlineVideo, item, index) {
  const video = inlineVideo.src
    ? mediaNode('video', inlineVideo.src) : mediaFor(post, item, index);
  video.currentTime = inlineVideo.currentTime;
  inlineVideo.pause();
  get('video-player-body').replaceChildren(video);
  videoPlayer.showModal();
  syncFeedVideo();
  video.play().catch(() => {});
}

function showGallery(container, items, slideFor) {
  if (items.length === 1) {
    container.append(slideFor(items[0], 0));
    return;
  }
  const track = document.createElement('div');
  const controls = document.createElement('div');
  const count = document.createElement('span');
  const back = document.createElement('button');
  const forward = document.createElement('button');
  track.className = 'gallery-track';
  track.tabIndex = 0;
  track.setAttribute('aria-label', '첨부 사진 및 동영상');
  controls.className = 'gallery-controls';
  let index = 0;
  function paint() {
    count.textContent = (index + 1) + ' / ' + items.length;
    back.disabled = index === 0;
    forward.disabled = index === items.length - 1;
  }
  for (const [button, step, label, icon] of [[back,-1,'이전 사진 또는 동영상','‹'],[forward,1,'다음 사진 또는 동영상','›']]) {
    button.type = 'button';
    button.textContent = icon;
    button.setAttribute('aria-label', label);
    button.onclick = () => track.scrollTo({ left: track.clientWidth * (index + step), behavior: 'smooth' });
  }
  items.forEach((item, position) => {
    const slide = document.createElement('div');
    slide.className = 'gallery-slide';
    slide.append(slideFor(item, position));
    track.append(slide);
  });
  track.addEventListener('scroll', () => {
    if (!track.clientWidth) return;
    const next = Math.max(0, Math.min(items.length - 1, Math.round(track.scrollLeft / track.clientWidth)));
    if (next !== index) {
      track.children[index].querySelector('video')?.pause();
      index = next;
      paint();
    }
  }, { passive: true });
  paint();
  controls.append(back, count, forward);
  container.append(track, controls);
}

function postMedia(post, item, index, inFeed) {
  const media = mediaFor(post, item, index);
  const frame = document.createElement('div');
  frame.className = 'attachment-frame';
  frame.append(media);
  if (item.kind !== 'video') return frame;
  const expand = document.createElement('button');
  expand.type = 'button';
  expand.className = inFeed ? 'video-expand video-expand-feed' : 'video-expand';
  expand.textContent = '크게 재생';
  expand.onclick = () => openVideo(post, media, item, index);
  frame.append(expand);
  if (inFeed && videoObserver) {
    media.controls = false;
    media.defaultMuted = true;
    media.muted = true;
    media.loop = true;
    feedVideos.set(media, 0);
    videoObserver.observe(media);
  }
  return frame;
}

function openCommentSheet(post, toggle) {
  commentPost = post;
  const form = get('sheet-comment-form');
  const list = get('sheet-comments');
  const error = get('sheet-comment-error');
  const submit = form.querySelector('button');
  const input = form.querySelector('input');
  const replyContext = get('reply-context');
  let replyTo = null;
  function chooseReply(comment) {
    replyTo = comment?.id || null;
    replyContext.hidden = !replyTo;
    get('reply-label').textContent = replyTo ? comment.author + ' 님에게 답글 작성 중' : '';
    input.placeholder = replyTo ? '답글 남기기' : '댓글 남기기';
    input.setAttribute('aria-label', replyTo ? '답글 내용' : '댓글 내용');
    submit.textContent = replyTo ? '답글 등록' : '등록';
  }
  function paint() {
    const byParent = new Map();
    const ids = new Set(post.comments.map((entry) => entry.id).filter(Boolean));
    for (const comment of post.comments) {
      const parent = ids.has(comment.replyTo) ? comment.replyTo : null;
      if (!byParent.has(parent)) byParent.set(parent, []);
      byParent.get(parent).push(comment);
    }
    const rows = [];
    const stack = (byParent.get(null) || []).map((comment) => [comment, 0]).reverse();
    while (stack.length) {
      const [comment, depth] = stack.pop();
      const line = document.createElement('article');
      const header = document.createElement('div');
      const avatar = document.createElement('span');
      const name = document.createElement('strong');
      const content = document.createElement('p');
      line.className = 'sheet-comment' + (depth ? ' sheet-reply' : '');
      if (depth > 1) line.className += ' sheet-reply-deep';
      header.className = 'sheet-comment-author';
      avatar.className = 'avatar';
      avatar.setAttribute('aria-hidden','true');
      setAvatar(avatar, comment.author, comment.avatarPath);
      name.textContent = comment.author;
      content.textContent = comment.body;
      header.append(avatar, name);
      line.append(header, content);
      if (comment.id) {
        const reply = document.createElement('button');
        reply.className = 'plain reply-button';
        reply.type = 'button';
        reply.textContent = '답글 달기';
        reply.onclick = () => { chooseReply(comment); input.focus(); };
        line.append(reply);
        const children = byParent.get(comment.id) || [];
        for (let index = children.length - 1; index >= 0; index--) stack.push([children[index], depth + 1]);
      }
      rows.push(line);
    }
    if (!rows.length) {
      const empty = document.createElement('p');
      empty.textContent = '아직 댓글이 없어요.';
      rows.push(empty);
    }
    list.replaceChildren(...rows);
  }
  form.reset();
  chooseReply(null);
  get('cancel-reply').onclick = () => { chooseReply(null); input.focus(); };
  submit.disabled = false;
  error.textContent = '';
  paint();
  form.onsubmit = async (event) => {
    event.preventDefault();
    const body = input.value.trim();
    if (!body || submit.disabled) return;
    submit.disabled = true;
    error.textContent = '';
    try {
      const parent = replyTo;
      const saved = shared ? await shared.comment(post.id, body, parent) : {
        id: self.crypto.randomUUID?.() || String(Date.now()), replyTo: parent, author: '나', body,
      };
      post.comments.push(saved);
      toggle.textContent = '댓글 ' + post.comments.length;
      savePosts();
      if (commentPost !== post) return;
      form.reset();
      chooseReply(null);
      paint();
      list.scrollTop = list.scrollHeight;
    } catch {
      if (commentPost === post) error.textContent = '댓글을 저장하지 못했어요. 다시 시도해 주세요.';
    } finally {
      if (commentPost === post) submit.disabled = false;
    }
  };
  commentsSheet.showModal();
  syncFeedVideo();
}

function makeCard(post, inFeed = false) {
  const card = get('card').content.firstElementChild.cloneNode(true);
  const time = card.querySelector('time');
  const like = card.querySelector('.like');
  const toggle = card.querySelector('.comment-toggle');
  const remove = card.querySelector('.remove');
  const profileLink = card.querySelector('.profile-link');
  profileLink.href = post.own ? '#mine' : '#profile/' + encodeURIComponent(post.authorId || post.author);
  profileLink.setAttribute('aria-label', post.author + ' 프로필 보기');
  profileLink.onclick = () => { if (postDetail.open) postDetail.close(); };
  card.querySelector('.author').textContent = post.author;
  setAvatar(card.querySelector('.avatar'), post.author, post.avatarPath);
  const caption = card.querySelector('.caption');
  caption.hidden = !post.caption;
  const captionAuthor = document.createElement('strong');
  captionAuthor.textContent = post.author;
  caption.append(captionAuthor, post.caption);
  const mediaContainer = card.querySelector('.media');
  showGallery(mediaContainer, post.mediaItems || [post], (item, index) => postMedia(post, item, index, inFeed));
  time.dateTime = post.date;
  time.textContent = postTimeLabel.format(new Date(post.date));
  remove.hidden = !post.own;

  function paintLike() {
    like.textContent = (post.liked ? '♥' : '♡') + ' 좋아요 ' + (post.likes + Number(post.liked));
    like.setAttribute('aria-pressed', String(post.liked));
  }

  like.onclick = async () => {
    if (shared) {
      like.disabled = true;
      try { await shared.like(post.id, !post.liked); }
      catch { localNotice('좋아요를 저장하지 못했어요. 다시 시도해 주세요.'); return; }
      finally { like.disabled = false; }
    }
    post.liked = !post.liked;
    paintLike();
    savePosts();
  };
  toggle.textContent = '댓글 ' + post.comments.length;
  toggle.onclick = () => openCommentSheet(post, toggle);
  remove.onclick = async () => {
    if (!confirm('이 게시물을 삭제할까요?')) return;
    if (shared) {
      remove.disabled = true;
      try { await shared.remove(post); }
      catch { localNotice('게시물을 삭제하지 못했어요. 다시 시도해 주세요.'); return; }
      finally { remove.disabled = false; }
    }
    posts = posts.filter((entry) => entry.id !== post.id);
    for (const [key, url] of urls) {
      if (!key.startsWith(post.id + ':')) continue;
      URL.revokeObjectURL(url);
      urls.delete(key);
    }
    if (postDetail.open) postDetail.close();
    savePosts();
    render();
  };
  paintLike();
  return card;
}

function render() {
  videoObserver?.disconnect();
  for (const video of feedVideos.keys()) video.pause();
  feedVideos.clear();
  const view = currentView();
  const familyStrip = get('family-strip');
  familyStrip.hidden = view !== 'feed';
  if (view === 'feed') renderCalendar(familyStrip);
  const isFeed = view === 'feed';
  const authorId = view === 'profile' ? profileAuthor() : null;
  const person = authorId ? shared?.participants().find((entry) => entry.id === authorId) : null;
  const author = authorId ? person?.display_name || posts.find((post) => (post.authorId || post.author) === authorId)?.author || '가족' : shared?.name() || '나';
  const [title, subtitle] = sections[view] ?? [author, ''];
  get('title').textContent = title;
  get('subtitle').textContent = subtitle;
  document.querySelectorAll('[data-view]').forEach((link) => {
    if (link.dataset.view === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  const visible = posts.filter((post) => {
    if (isFeed) return sameDay(new Date(post.date), selectedDate);
    return view === 'mine' ? post.own : !post.own && (post.authorId || post.author) === authorId;
  });
  get('profile').hidden = isFeed;
  const avatarPath = authorId
    ? person?.avatar_path || visible[0]?.avatarPath
    : shared?.avatarPath();
  setAvatar(get('profile-avatar'), author, avatarPath);
  get('profile-actions').hidden = view !== 'mine' || !shared;
  get('profile-name').textContent = author;
  get('profile-count').textContent = '게시물 ' + visible.length + '건';
  postList.classList.toggle('profile-grid', !isFeed && visible.length > 0);
  if (visible.length) {
    postList.replaceChildren(...visible.map((post) => isFeed ? makeCard(post, true) : makeThumbnail(post)));
  } else {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = view === 'feed' ? '이 날짜에는 등록된 게시물이 없어요.' : '아직 게시물이 없어요.';
    postList.replaceChildren(empty);
  }
}

function sameDay(left, right) {
  return left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() && left.getDate() === right.getDate();
}

function renderCalendar(container, today = new Date()) {
  const header = document.createElement('div');
  header.className = 'calendar-header';
  const toggle = document.createElement('button');
  const calendar = document.createElement('div');
  const days = document.createElement('ol');
  const weekday = new Intl.DateTimeFormat('ko-KR', { weekday: 'short' });
  const selectedLabel = new Intl.DateTimeFormat('ko-KR', { year:'numeric', month:'2-digit', day:'2-digit' })
    .formatToParts(selectedDate).filter((part) => part.type !== 'literal').map((part) => part.value);
  toggle.type = 'button';
  toggle.className = 'calendar-toggle';
  toggle.textContent = selectedLabel[0] + '년 ' + selectedLabel[1] + '월 ' + selectedLabel[2] + '일 ' + (calendarExpanded ? '▲' : '▼');
  toggle.setAttribute('aria-expanded', String(calendarExpanded));
  toggle.setAttribute('aria-controls', 'calendar-dates');
  calendar.id = 'calendar-dates';
  calendar.hidden = !calendarExpanded;
  toggle.onclick = () => {
    calendarExpanded = !calendarExpanded;
    renderCalendar(container);
    container.querySelector('.calendar-toggle')?.focus();
  };
  header.append(toggle);
  container.replaceChildren(header, calendar);
  if (!calendarExpanded) return;
  const navigation = document.createElement('div');
  for (const [offset, label, icon] of [[-7, '이전 주', '‹'], [7, '다음 주', '›']]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = icon;
    button.setAttribute('aria-label', label);
    button.dataset.week = String(offset);
    button.onclick = () => {
      selectedDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate() + offset);
      render();
      container.querySelector(`[data-week="${offset}"]`)?.focus();
    };
    navigation.append(button);
  }
  header.append(navigation);
  days.className = 'calendar-days';
  const dateCounts = new Map();
  for (const post of posts) {
    const key = new Date(post.date).toDateString();
    dateCounts.set(key, (dateCounts.get(key) || 0) + 1);
  }
  for (let index = -14; index < 21; index++) {
    const date = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate() - selectedDate.getDay() + index);
    const day = document.createElement('li');
    const button = document.createElement('button');
    const label = document.createElement('span');
    const number = document.createElement('span');
    const count = document.createElement('span');
    count.className = 'day-count';
    label.textContent = weekday.format(date);
    number.textContent = String(date.getDate());
    count.textContent = (dateCounts.get(date.toDateString()) || 0) + '건';
    button.type = 'button';
    button.dataset.day = date.toDateString();
    button.setAttribute('aria-label', dateLabel.format(date) + ', 게시물 ' + count.textContent);
    button.setAttribute('aria-pressed', String(sameDay(date, selectedDate)));
    if (sameDay(date, today)) button.setAttribute('aria-current', 'date');
    button.onclick = () => {
      selectedDate = date;
      render();
      container.querySelector(`[data-day="${date.toDateString()}"]`)?.focus();
    };
    button.append(label, number, count);
    day.append(button);
    days.append(day);
  }
  calendar.append(days);
  days.scrollLeft = days.clientWidth * 2;
}

function validate(files) {
  if (!files.length || files.some((file) => !file.size)) return '사진 또는 동영상을 선택해 주세요.';
  if (files.length > 10) return '게시물 하나에 최대 10개까지 올릴 수 있어요.';
  if (files.some((file) => file.size > 50_000_000)) return '각 사진과 동영상은 50MB 이하로 선택해 주세요.';
  if (files.some((file) => !/^(image|video)\//.test(file.type))) return '사진 또는 동영상 파일만 올릴 수 있어요.';
  return '';
}

function clearPreview() {
  previewUrls.forEach((url) => URL.revokeObjectURL(url));
  previewUrls = [];
  get('file-preview').replaceChildren();
}

fileInput.onchange = () => {
  clearPreview();
  const files = [...fileInput.files];
  const error = files.length ? validate(files) : '';
  if (error) {
    localNotice(error);
    fileInput.value = '';
  }
  if (!files.length || error) return;
  localNotice('');
  previewUrls = files.map((file) => URL.createObjectURL(file));
  showGallery(get('file-preview'), files, (file, index) => mediaNode(file.type.split('/')[0], previewUrls[index]));
  composer.showModal();
  syncFeedVideo();
};

upload.onsubmit = async (event) => {
  event.preventDefault();
  const files = [...fileInput.files];
  const error = validate(files);
  get('upload-error').textContent = error;
  if (error) return;
  const draft = {
    id: self.crypto.randomUUID?.() ?? String(Date.now()) + Math.random(),
    author: shared?.name() || '나', own: true, date: new Date().toISOString(), kind: files[0].type.split('/')[0],
    caption: get('caption').value.trim(), likes: 0, liked: false, comments: [],
    mediaItems: files.map((blob) => ({ blob, kind: blob.type.split('/')[0] })),
  };
  if (shared) {
    const submit = upload.querySelector('button[type="submit"]');
    const close = upload.querySelector('[data-close]');
    submit.disabled = true;
    close.disabled = true;
    composer.oncancel = (event) => event.preventDefault();
    submit.textContent = '올리는 중…';
    try {
      const published = await shared.publish(draft);
      posts.unshift(published);
    } catch (failure) {
      get('upload-error').textContent = failure.userMessage || '게시물을 올리지 못했어요. 다시 시도해 주세요.';
      return;
    } finally {
      submit.disabled = false;
      close.disabled = false;
      composer.oncancel = null;
      submit.textContent = '앨범에 올리기';
    }
  } else {
    posts.unshift(draft);
  }
  savePosts();
  composer.close();
  selectedDate = new Date();
  location.hash = 'feed';
  render();
};

get('add').onclick = () => fileInput.click();
composer.onclose = () => {
  upload.reset();
  fileInput.value = '';
  get('upload-error').textContent = '';
  clearPreview();
  syncFeedVideo();
};
document.querySelectorAll('[data-close]').forEach((button) => {
  button.onclick = () => button.closest('dialog').close();
});
get('reset').onclick = () => {
  if (!confirm('이 브라우저의 체험 게시물과 댓글을 모두 지울까요?')) return;
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
  posts = samplePosts();
  savePosts();
  render();
};
window.addEventListener('hashchange', () => {
  if (commentsSheet.open) commentsSheet.close();
  if (postDetail.open) postDetail.close();
  render();
});
commentsSheet.onclose = () => {
  commentPost = undefined;
  syncFeedVideo();
};
postDetail.onclose = () => {
  get('post-detail-body').replaceChildren();
  syncFeedVideo();
};
videoPlayer.onclose = () => {
  const playerBody = get('video-player-body');
  playerBody.querySelector('video')?.pause();
  playerBody.replaceChildren();
  syncFeedVideo();
};
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && currentView() === 'feed') renderCalendar(get('family-strip'));
  if (document.hidden) get('video-player-body').querySelector('video')?.pause();
  syncFeedVideo();
});

async function start() {
  get('add').disabled = get('reset').disabled = true;
  if (shared) {
    const nameEditor = get('name-editor');
    const nameForm = get('name-form');
    const nameInput = get('display-name');
    const nameFeedback = get('name-feedback');
    get('change-name').onclick = () => {
      nameInput.value = shared.name();
      nameFeedback.textContent = '';
      nameEditor.showModal();
    };
    nameForm.onsubmit = async (event) => {
      event.preventDefault();
      const name = nameInput.value.trim();
      if (!name) { nameFeedback.textContent = '이름을 입력해 주세요.'; return; }
      const submit = nameForm.querySelector('button[type="submit"]');
      submit.disabled = true;
      try {
        await shared.updateName(name);
        nameEditor.close();
        localNotice('이름을 변경했어요.');
      } catch {
        nameFeedback.textContent = '이름을 바꾸지 못했어요. 다시 시도해 주세요.';
      } finally { submit.disabled = false; }
    };
    const avatarInput = get('avatar-file');
    const changeAvatar = get('change-avatar');
    changeAvatar.onclick = () => avatarInput.click();
    avatarInput.onchange = async () => {
      const file = avatarInput.files[0];
      avatarInput.value = '';
      if (!file) return;
      changeAvatar.disabled = true;
      try {
        await shared.updateAvatar(file);
        localNotice('프로필 사진을 변경했어요.');
      } catch (error) {
        localNotice(error.userMessage || '프로필 사진을 바꾸지 못했어요. 다시 시도해 주세요.');
      } finally {
        changeAvatar.disabled = false;
      }
    };
    enablePullRefresh();
    const people = get('participants-panel');
    get('member-count').onclick = () => {
      const list = get('participants-list');
      list.replaceChildren(...shared.participants().map((person) => {
        const item = document.createElement('li');
        const link = document.createElement('a');
        const avatar = document.createElement('span');
        avatar.className = 'avatar';
        avatar.setAttribute('aria-hidden','true');
        setAvatar(avatar, person.display_name, person.avatar_path);
        link.href = person.own ? '#mine' : '#profile/' + encodeURIComponent(person.id);
        link.append(avatar, person.display_name);
        link.onclick = () => people.close();
        item.append(link);
        return item;
      }));
      people.showModal();
    };
    shared.start((incoming) => {
      posts = incoming;
      get('add').disabled = false;
      render();
    }, (postId) => {
      const post = posts.find((entry) => entry.id === postId);
      if (!post) { localNotice('게시물이 삭제되었거나 불러오지 못했어요.'); return; }
      postDetailBody(post);
    });
    return;
  }
  try {
    database = await openStore();
    const saved = await readPosts();
    if (Array.isArray(saved)) {
      const sample = posts[0];
      posts = saved.map((post) => post.id === sample.id ? { ...post, src: sample.src } : post);
    }
  } catch {
    database = undefined;
    localNotice('이 브라우저에서는 체험 기록을 저장할 수 없어요. 창을 닫으면 입력한 내용이 사라집니다.');
  } finally {
    get('add').disabled = get('reset').disabled = false;
    render();
  }
}

function postDetailBody(post) {
  get('post-detail-body').replaceChildren(makeCard(post));
  postDetail.showModal();
}

function enablePullRefresh() {
  let start;
  const threshold = 75;
  const ready = () => !get('family-layout').hidden && currentView() === 'feed' &&
    !composer.open && !postDetail.open && !videoPlayer.open && !commentsSheet.open &&
    !get('approval-panel').open && !get('settings-panel').open && !get('name-editor').open &&
    !get('participants-panel').open && !get('activity-panel').open;
  document.addEventListener('touchstart', (event) => {
    const touch = event.touches[0];
    start = ready() && window.scrollY <= 0 && event.touches.length === 1
      ? { x: touch.clientX, y: touch.clientY } : undefined;
  }, { passive: true });
  document.addEventListener('touchcancel', () => { start = undefined; }, { passive: true });
  document.addEventListener('touchend', (event) => {
    const origin = start;
    start = undefined;
    const end = event.changedTouches[0];
    if (!origin || !end || !ready() || window.scrollY > 0) return;
    const distance = end.clientY - origin.y;
    if (distance >= threshold && distance > Math.abs(end.clientX - origin.x) * 1.4) {
      void shared.refreshFeed();
    }
  }, { passive: true });
}

start();

