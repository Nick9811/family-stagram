'use strict';

const get = (id) => document.getElementById(id);
const postList = get('posts');
const composer = get('compose');
const postDetail = get('post-detail');
const videoPlayer = get('video-player');
const upload = get('upload');
const fileInput = get('file');
const openComments = new Set();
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
let previewUrl;
let database;
const shared = window.FAMILY_BACKEND;
let posts = shared ? [] : samplePosts();
let nextWrite = Promise.resolve();

function samplePosts() {
  return [{
    id: 'picnic', author: '엄마', date: '2026-11-22T11:00:00+09:00',
    kind: 'image', src: '__PICNIC__', own: false, likes: 3, liked: false,
    caption: '한강에 돗자리 펴고 간식 먹은 날. 바람이 조금 차도 같이 나오니 좋더라.',
    comments: [{ author: '아빠', body: '귤 챙겨 가길 잘했지 🍊' }],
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

function mediaFor(post) {
  if (post.blob && !urls.has(post.id)) urls.set(post.id, URL.createObjectURL(post.blob));
  const media = mediaNode(post.kind, post.src || urls.get(post.id), {
    sample: !post.own, description: post.caption,
  });
  if (shared && post.mediaPath) {
    shared.media(post.mediaPath).then((url) => {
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
  if (!document.hidden && !composer.open && !postDetail.open && !videoPlayer.open) {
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

function openVideo(post, inlineVideo) {
  const video = inlineVideo.src
    ? mediaNode('video', inlineVideo.src) : mediaFor(post);
  video.currentTime = inlineVideo.currentTime;
  inlineVideo.pause();
  get('video-player-body').replaceChildren(video);
  videoPlayer.showModal();
  syncFeedVideo();
  video.play().catch(() => {});
}

function makeCard(post, inFeed = false) {
  const card = get('card').content.firstElementChild.cloneNode(true);
  const time = card.querySelector('time');
  const like = card.querySelector('.like');
  const toggle = card.querySelector('.comment-toggle');
  const comments = card.querySelector('.comments');
  const list = card.querySelector('.comment-list');
  const remove = card.querySelector('.remove');
  const form = card.querySelector('.comment-form');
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
  const media = mediaFor(post);
  const mediaContainer = card.querySelector('.media');
  mediaContainer.append(media);
  if (post.kind === 'video') {
    const expand = document.createElement('button');
    expand.type = 'button';
    expand.className = inFeed ? 'video-expand video-expand-feed' : 'video-expand';
    expand.textContent = '크게 재생';
    expand.onclick = () => openVideo(post, media);
    mediaContainer.append(expand);
    if (inFeed && videoObserver) {
      media.controls = false;
      media.defaultMuted = true;
      media.muted = true;
      media.loop = true;
      feedVideos.set(media, 0);
      videoObserver.observe(media);
    }
  }
  time.dateTime = post.date;
  time.textContent = postTimeLabel.format(new Date(post.date));
  remove.hidden = !post.own;

  function paintLike() {
    like.textContent = (post.liked ? '♥' : '♡') + ' 좋아요 ' + (post.likes + Number(post.liked));
    like.setAttribute('aria-pressed', String(post.liked));
  }

  function paintComments() {
    const open = openComments.has(post.id);
    toggle.textContent = '댓글 ' + post.comments.length;
    toggle.setAttribute('aria-expanded', String(open));
    comments.hidden = !open;
    if (!open) return;
    const rows = post.comments.map(({ author, body }) => {
      const line = document.createElement('p');
      const name = document.createElement('strong');
      name.textContent = author;
      line.append(name, '  ' + body);
      return line;
    });
    list.replaceChildren(...rows);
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
  toggle.onclick = () => {
    if (openComments.has(post.id)) openComments.delete(post.id);
    else openComments.add(post.id);
    paintComments();
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const body = form.querySelector('input').value.trim();
    if (!body) return;
    if (shared) {
      const submit = form.querySelector('button');
      submit.disabled = true;
      try { await shared.comment(post.id, body); }
      catch { localNotice('댓글을 저장하지 못했어요. 다시 시도해 주세요.'); return; }
      finally { submit.disabled = false; }
    }
    post.comments.push({ author: shared?.name() || '나', body });
    form.reset();
    paintComments();
    savePosts();
  };
  remove.onclick = async () => {
    if (!confirm('이 게시물을 삭제할까요?')) return;
    if (shared) {
      remove.disabled = true;
      try { await shared.remove(post); }
      catch { localNotice('게시물을 삭제하지 못했어요. 다시 시도해 주세요.'); return; }
      finally { remove.disabled = false; }
    }
    posts = posts.filter((entry) => entry.id !== post.id);
    URL.revokeObjectURL(urls.get(post.id));
    urls.delete(post.id);
    openComments.delete(post.id);
    if (postDetail.open) postDetail.close();
    savePosts();
    render();
  };
  paintLike();
  paintComments();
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

function validate(file) {
  if (!file || !file.size) return '사진 또는 동영상을 선택해 주세요.';
  if (file.size > 50_000_000) return '50MB 이하 파일을 선택해 주세요.';
  if (!/^(image|video)\//.test(file.type)) return '사진 또는 동영상 파일만 올릴 수 있어요.';
  return '';
}

function clearPreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = undefined;
  get('file-preview').replaceChildren();
}

fileInput.onchange = () => {
  clearPreview();
  const file = fileInput.files[0];
  const error = file ? validate(file) : '';
  if (error) {
    localNotice(error);
    fileInput.value = '';
  }
  if (!file || error) return;
  localNotice('');
  previewUrl = URL.createObjectURL(file);
  get('file-preview').append(mediaNode(file.type.split('/')[0], previewUrl));
  composer.showModal();
  syncFeedVideo();
};

upload.onsubmit = async (event) => {
  event.preventDefault();
  const file = fileInput.files[0];
  const error = validate(file);
  get('upload-error').textContent = error;
  if (error) return;
  const draft = {
    id: self.crypto.randomUUID?.() ?? String(Date.now()) + Math.random(),
    author: shared?.name() || '나', own: true, date: new Date().toISOString(), kind: file.type.split('/')[0],
    caption: get('caption').value.trim(), blob: file, likes: 0, liked: false, comments: [],
  };
  if (shared) {
    const submit = upload.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      const published = await shared.publish(draft);
      posts.unshift(published);
    } catch (failure) {
      get('upload-error').textContent = failure.userMessage || '게시물을 올리지 못했어요. 다시 시도해 주세요.';
      return;
    } finally { submit.disabled = false; }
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
  openComments.clear();
  posts = samplePosts();
  savePosts();
  render();
};
window.addEventListener('hashchange', () => {
  if (postDetail.open) postDetail.close();
  render();
});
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
    !composer.open && !postDetail.open && !videoPlayer.open &&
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

