'use strict';

window.FAMILY_BACKEND = (() => {
  const get = (id) => document.getElementById(id);
  const config = window.FAMILY_CONFIG;
  const loginIdPattern = /^[a-z0-9][a-z0-9_-]{2,23}$/;
  const loginDomain = 'taoqkmtlxiwayblyrdke.supabase.co';
  const mediaTypes = new Map([
    ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['image/gif', 'gif'],
    ['video/mp4', 'mp4'], ['video/webm', 'webm'], ['video/quicktime', 'mov'],
  ]);
  const signed = new Map();
  let client;
  let member;
  let applyPosts;
  let refreshPending;
  let directory = [];
  const storage = () => client.storage.from('family-media');
  const toLoginId = (value) => value.trim().toLowerCase();
  const authAddress = (loginId) => loginId + '@' + loginDomain;

  async function unwrap(request) {
    const { data, error } = await request;
    if (error) throw error;
    return data;
  }

  async function rows(table, columns, ...keys) {
    const results = [];
    const size = 250;
    for (let start = 0;; start += size) {
      let query = client.from(table).select(columns);
      for (const key of keys) query = query.order(key);
      const page = await unwrap(query.range(start, start + size - 1));
      results.push(...page);
      if (page.length < size) return results;
    }
  }

  async function refresh() {
    const [posts, comments, likes, members] = await Promise.all([
      rows('posts', 'id,author_id,created_at,caption,media_path,media_kind,extra_media,members!posts_author_id_fkey(display_name,avatar_path)', 'created_at', 'id'),
      rows('comments', 'id,post_id,reply_to,body,members!comments_author_id_fkey(display_name,avatar_path)', 'created_at', 'id'),
      rows('likes', 'post_id,member_id', 'post_id', 'member_id'),
      rows('members', 'id,display_name,avatar_path', 'display_name', 'id'),
    ]);
    const mapped = new Map(posts.map((post) => [post.id, {
      id: post.id, authorId: post.author_id, author: post.members.display_name, own: post.author_id === member.id,
      date: post.created_at, caption: post.caption, mediaPath: post.media_path, kind: post.media_kind,
      avatarPath: post.members.avatar_path,
      mediaItems: [{ kind: post.media_kind, mediaPath: post.media_path },
        ...(post.extra_media || []).map(({ kind, path }) => ({ kind, mediaPath: path }))],
      comments: [], liked: false, likes: 0,
    }]));
    for (const comment of comments) {
      mapped.get(comment.post_id)?.comments.push({
        id: comment.id, replyTo: comment.reply_to, author: comment.members.display_name,
        avatarPath: comment.members.avatar_path, body: comment.body,
      });
    }
    for (const like of likes) {
      const post = mapped.get(like.post_id);
      if (!post) continue;
      if (like.member_id === member.id) post.liked = true;
      else post.likes++;
    }
    directory = members.map((person) => ({ ...person, own: person.id === member.id }));
    applyPosts([...mapped.values()].reverse());
    const count = get('member-count');
    count.textContent = '참여자 ' + directory.length + '명';
    count.hidden = false;
  }

  function startActivity(onOpenPost) {
    const button = get('open-activity');
    const panel = get('activity-panel');
    const list = get('activity-list');
    const badge = get('activity-badge');
    const key = 'familystagram-activity-v1:' + member.id;
    const time = new Intl.DateTimeFormat('ko-KR', { dateStyle:'short', timeStyle:'short' });
    let state;
    let checking = false;
    try { state = JSON.parse(localStorage.getItem(key)); } catch {}
    if (!state?.cursor || !Array.isArray(state.items)) state = { cursor: new Date().toISOString(), items: [] };
    function paint() {
      try { localStorage.setItem(key, JSON.stringify(state)); } catch {}
      const unread = state.items.filter((event) => !event.read).length;
      badge.hidden = !unread;
      badge.textContent = String(unread);
      button.setAttribute('aria-label', unread ? '알림 ' + unread + '개' : '알림');
      if (!panel.open) return;
      get('activity-empty').hidden = state.items.length > 0;
      list.replaceChildren(...state.items.map((event) => {
        const row = document.createElement('li');
        const link = document.createElement('button');
        const when = document.createElement('time');
        link.type = 'button';
        link.textContent = event.name + (event.kind === 'post' ? ' 님이 새 게시물을 올렸어요.' : ' 님이 댓글을 남겼어요.');
        when.dateTime = event.at;
        when.textContent = time.format(new Date(event.at));
        link.append(when);
        link.onclick = async () => {
          panel.close();
          await refreshFeed();
          onOpenPost(event.postId);
        };
        row.append(link);
        return row;
      }));
    }
    async function check() {
      if (document.hidden || checking) return;
      checking = true;
      try {
        const since = state.cursor;
        const [posts, comments] = await Promise.all([
          unwrap(client.from('posts').select('id,author_id,created_at,members!posts_author_id_fkey(display_name)').gte('created_at', since).order('created_at', {ascending:false}).limit(100)),
          unwrap(client.from('comments').select('id,post_id,author_id,created_at,members!comments_author_id_fkey(display_name)').gte('created_at', since).order('created_at', {ascending:false}).limit(100)),
        ]);
        const cursor = posts.concat(comments).reduce((latest, row) => {
          return Date.parse(row.created_at) > Date.parse(latest) ? row.created_at : latest;
        }, since);
        const known = new Set(state.items.map((event) => event.id));
        const incoming = posts.map((row) => ({ ...row, kind:'post', post_id: row.id }))
          .concat(comments.map((row) => ({ ...row, kind:'comment' })))
          .filter((row) => row.author_id !== member.id && !known.has(row.kind + ':' + row.id));
        state.cursor = cursor;
        state.items = incoming.map((row) => ({
          id: row.kind + ':' + row.id, postId:row.post_id, kind:row.kind,
          name:row.members.display_name, at:row.created_at, read:panel.open,
        })).concat(state.items).sort((a,b) => Date.parse(b.at) - Date.parse(a.at)).slice(0,50);
        paint();
      } catch {
        // Keep the last successful cursor so a temporary failure can be retried.
      } finally { checking = false; }
    }
    button.hidden = false;
    button.onclick = () => {
      for (const event of state.items) event.read = true;
      panel.showModal();
      paint();
      void check();
    };
    paint();
    void check();
    setInterval(check, 30000);
    document.addEventListener('visibilitychange', check);
  }

  async function start(onPosts, onOpenPost) {
    applyPosts = onPosts;
    const feedback = get('account-feedback');
    if (!config?.url || !config?.publishableKey || !window.supabase) {
      feedback.textContent = '관리자가 앨범 연결을 설정하면 로그인할 수 있어요.';
      return;
    }
    try {
      client = window.supabase.createClient(config.url, config.publishableKey, {
        auth: { persistSession: true, autoRefreshToken: true },
      });
    } catch {
      feedback.textContent = '앨범 연결 설정을 확인해 주세요.';
      return;
    }
    const form = get('sign-in');
    const signup = get('sign-up');
    const signupFeedback = get('signup-feedback');
    const toggleSignup = get('toggle-signup');
    const checkApproval = get('check-approval');
    const signIn = form.querySelector('button');
    const logout = get('sign-out');
    const settings = get('open-settings');
    const settingsPanel = get('settings-panel');
    const manage = get('manage-signups');
    const panel = get('approval-panel');
    const approvalFeedback = get('approval-feedback');
    const approvalList = get('approval-list');

    async function loadPending() {
      approvalFeedback.textContent = '가입 신청을 불러오는 중…';
      approvalList.replaceChildren();
      try {
        const pending = await unwrap(client.rpc('pending_family_signups'));
        approvalFeedback.textContent = pending.length
          ? '가입자에게 직접 확인한 뒤 승인해 주세요.'
          : '대기 중인 가입 신청이 없습니다.';
        for (const request of pending) {
          const row = document.createElement('li');
          const identity = document.createElement('span');
          const approve = document.createElement('button');
          const suffix = '@' + loginDomain;
          const loginId = request.email.endsWith(suffix) ? request.email.slice(0, -suffix.length) : '이전 방식 계정';
          identity.textContent = (request.requested_name || '이름 미입력') + ' · ' + loginId;
          approve.type = 'button';
          approve.className = 'primary';
          approve.textContent = '승인';
          approve.onclick = async () => {
            if (!confirm(identity.textContent + ' 계정에 가족 앨범 접근을 허용할까요?')) return;
            approve.disabled = true;
            try {
              await unwrap(client.rpc('approve_family_signup', { requested_id: request.id }));
              await loadPending();
            } catch {
              approvalFeedback.textContent = '승인하지 못했어요. 다시 시도해 주세요.';
              approve.disabled = false;
            }
          };
          row.append(identity, approve);
          approvalList.append(row);
        }
      } catch {
        approvalFeedback.textContent = '가입 신청을 불러오지 못했어요.';
      }
    }
    manage.onclick = () => {
      settingsPanel.close();
      panel.showModal();
      void loadPending();
    };
    async function openSession(session) {
      logout.hidden = !session;
      settings.hidden = !session;
      manage.hidden = true;
      signup.hidden = true;
      toggleSignup.hidden = Boolean(session);
      checkApproval.hidden = true;
      if (!session) {
        feedback.textContent = '';
        form.hidden = false;
        return;
      }
      form.hidden = true;
      feedback.textContent = '가족 앨범을 불러오는 중…';
      try {
        const admin = typeof client.rpc === 'function'
          ? await unwrap(client.rpc('is_family_admin')).catch(() => false) : false;
        manage.hidden = !admin;
        member = await unwrap(client.from('members').select('id,display_name,avatar_path').eq('id', session.user.id).maybeSingle());
        if (!member) {
          feedback.textContent = '관리자 승인 대기 중입니다. 승인되면 가족 게시물을 볼 수 있어요.';
          get('push-status').textContent = '가입이 승인되면 휴대폰 푸시를 켤 수 있어요.';
          checkApproval.hidden = false;
          return;
        }
        await refresh();
        get('account').hidden = true;
        get('family-layout').hidden = false;
        void window.FAMILY_PUSH?.initialize(client);
        if (typeof onOpenPost === 'function') startActivity(onOpenPost);
      } catch (error) {
        console.error('Family album load failed', error.code || error.name, error.message);
        feedback.textContent = '앨범을 불러오지 못했어요. 페이지를 새로고침해 주세요.';
      }
    }
    toggleSignup.onclick = () => {
      const showSignup = signup.hidden;
      signup.hidden = !showSignup;
      form.hidden = showSignup;
      signupFeedback.textContent = '';
      toggleSignup.textContent = showSignup ? '로그인으로 돌아가기' : '회원가입';
      feedback.textContent = showSignup ? '가입한 뒤 관리자가 승인하면 앨범을 볼 수 있어요.' : '';
    };
    signup.onsubmit = async (event) => {
      event.preventDefault();
      const submit = signup.querySelector('button');
      const displayName = signup.elements.displayName.value.trim();
      const loginId = toLoginId(signup.elements.loginId.value);
      const password = signup.elements.password.value;
      if (!displayName) {
        signupFeedback.textContent = '표시 이름을 입력해 주세요.';
        return;
      }
      if (!loginIdPattern.test(loginId)) {
        signupFeedback.textContent = '아이디는 영문·숫자로 시작하고 영문·숫자·밑줄·하이픈 3~24자로 입력해 주세요.';
        return;
      }
      if (password.length < 8) {
        signupFeedback.textContent = '비밀번호를 8자 이상 입력해 주세요.';
        return;
      }
      submit.disabled = true;
      toggleSignup.disabled = true;
      signupFeedback.textContent = '가입을 요청하는 중…';
      try {
        const { session } = await unwrap(client.auth.signUp({
          email: authAddress(loginId),
          password,
          options: { data: { display_name: displayName } },
        }));
        signup.reset();
        await openSession(session);
        if (!session) feedback.textContent = '가입 처리 상태를 확인할 수 없어요. 로그인해 보거나 관리자에게 문의해 주세요.';
      } catch (error) {
        if (error.code === 'signup_disabled') signupFeedback.textContent = '현재 가입 접수를 준비 중이에요.';
        else if (['user_already_exists', 'email_exists'].includes(error.code)) signupFeedback.textContent = '이미 사용 중인 아이디예요. 가입한 적이 있다면 로그인해 주세요.';
        else if (error.status === 429) signupFeedback.textContent = '가입 요청이 너무 많아요. 잠시 뒤 다시 시도해 주세요.';
        else signupFeedback.textContent = '가입하지 못했어요. 잠시 뒤 다시 시도해 주세요.';
      } finally {
        submit.disabled = false;
        toggleSignup.disabled = false;
      }
    };
    checkApproval.onclick = () => location.reload();
    form.onsubmit = async (event) => {
      event.preventDefault();
      signIn.disabled = true;
      feedback.textContent = '로그인 중…';
      try {
        const loginId = toLoginId(form.elements.loginId.value);
        if (!loginIdPattern.test(loginId)) throw new Error('Invalid login ID');
        const { session } = await unwrap(client.auth.signInWithPassword({
          email: authAddress(loginId), password: form.elements.password.value,
        }));
        form.reset();
        await openSession(session);
      } catch {
        feedback.textContent = '로그인하지 못했어요. 아이디와 비밀번호를 확인해 주세요.';
      } finally { signIn.disabled = false; }
    };
    logout.onclick = async () => {
      logout.disabled = true;
      try {
        try { await window.FAMILY_PUSH?.disable(); } catch {}
        await unwrap(client.auth.signOut({ scope: 'local' }));
        location.reload();
      } catch {
        if (get('account').hidden) get('account-action-feedback').textContent = '로그아웃하지 못했어요.';
        else feedback.textContent = '로그아웃하지 못했어요.';
      } finally { logout.disabled = false; }
    };
    settings.onclick = () => settingsPanel.showModal();
    try {
      const { session } = await unwrap(client.auth.getSession());
      await openSession(session);
    } catch {
      feedback.textContent = '앨범 연결이 끊겼어요. 페이지를 새로고침해 주세요.';
    }
  }

  async function refreshFeed() {
    if (!member || refreshPending) return refreshPending;
    const status = get('account-action-feedback');
    status.textContent = '불러오는 중…';
    refreshPending = (async () => {
      try {
        member = await unwrap(client.from('members').select('id,display_name,avatar_path').eq('id', member.id).single());
        await refresh();
        status.textContent = '';
      } catch {
        status.textContent = '피드를 새로고침하지 못했어요.';
      } finally {
        refreshPending = undefined;
      }
    })();
    return refreshPending;
  }

  async function media(path, bucket = 'family-media') {
    const key = bucket + '/' + path;
    const saved = signed.get(key);
    if (saved && saved.until > Date.now()) return saved.pending;
    const pending = unwrap(client.storage.from(bucket).createSignedUrl(path, 900)).then((data) => data.signedUrl);
    signed.set(key, { pending, until: Date.now() + 12 * 60 * 1000 });
    try { return await pending; }
    catch (error) {
      if (signed.get(key)?.pending === pending) signed.delete(key);
      throw error;
    }
  }

  async function updateAvatar(file) {
    const extension = mediaTypes.get(file.type);
    if (!['jpg', 'png', 'webp'].includes(extension) || !file.size || file.size > 3_000_000) {
      throw { userMessage: '3MB 이하의 JPG, PNG 또는 WebP 사진을 선택해 주세요.' };
    }
    const bucket = client.storage.from('family-avatars');
    const path = member.id + '/' + crypto.randomUUID() + '.' + extension;
    const previous = member.avatar_path;
    await unwrap(bucket.upload(path, file, { contentType: file.type }));
    try {
      member = await unwrap(client.from('members').update({ avatar_path: path })
        .eq('id', member.id).select('id,display_name,avatar_path').single());
    } catch (error) {
      await bucket.remove([path]);
      throw error;
    }
    if (previous) {
      signed.delete('family-avatars/' + previous);
      await bucket.remove([previous]);
    }
    await refreshFeed();
  }

  async function updateName(name) {
    member = await unwrap(client.from('members').update({ display_name: name })
      .eq('id', member.id).select('id,display_name,avatar_path').single());
    await refreshFeed();
  }

  async function publish(draft) {
    const files = draft.mediaItems;
    if (files.some(({ blob }) => !mediaTypes.has(blob.type))) {
      throw { userMessage: '사진은 JPG, PNG, WebP, GIF, 동영상은 MP4, WebM, MOV로 올려주세요.' };
    }
    const items = files.map(({ blob, kind }, index) => ({
      kind, path: member.id + '/' + draft.id + (index ? '-' + (index + 1) : '') + '.' + mediaTypes.get(blob.type),
    }));
    const uploaded = [];
    try {
      for (const [index, item] of items.entries()) {
        const { blob } = files[index];
        await unwrap(storage().upload(item.path, blob, { contentType: blob.type, cacheControl: '0' }));
        uploaded.push(item.path);
      }
    } catch (error) {
      if (uploaded.length) await storage().remove(uploaded);
      throw error;
    }
    const mediaPath = items[0].path;
    let row;
    try {
      row = await unwrap(client.from('posts').insert({
        id: draft.id, author_id: member.id, caption: draft.caption, media_path: mediaPath,
        media_kind: draft.kind, extra_media: items.slice(1),
      }).select('created_at').single());
    } catch (error) {
      if (/^[0-9A-Z]{5}$/.test(error.code || '')) await storage().remove(uploaded);
      throw error;
    }
    return {
      ...draft, mediaPath, mediaItems: items.map(({ kind, path }) => ({ kind, mediaPath: path })),
      authorId: member.id, avatarPath: member.avatar_path, date: row.created_at,
    };
  }

  async function remove(post) {
    await unwrap(client.from('posts').delete().eq('id', post.id).select('id').single());
    const paths = (post.mediaItems || [post]).map((item) => item.mediaPath);
    for (const path of paths) signed.delete('family-media/' + path);
    const { error } = await storage().remove(paths);
    if (error) {
      get('account-action-feedback').textContent = '게시물을 삭제했어요. 저장 공간의 원본은 관리자가 정리해야 해요.';
    }
  }

  async function like(postId, active) {
    if (active) {
      const { error } = await client.from('likes').insert({ post_id: postId, member_id: member.id });
      if (error && error.code !== '23505') throw error;
    } else {
      await unwrap(client.from('likes').delete().eq('post_id', postId).eq('member_id', member.id));
    }
  }

  async function comment(postId, body, replyTo) {
    const saved = await unwrap(client.from('comments').insert({
      post_id: postId, author_id: member.id, body, reply_to: replyTo,
    }).select('id').single());
    return { id: saved.id, replyTo, author: member.display_name, avatarPath: member.avatar_path, body };
  }

  return {
    start, media, publish, remove, like, comment, refreshFeed, updateAvatar, updateName,
    avatar: (path) => media(path, 'family-avatars'),
    avatarPath: () => member?.avatar_path,
    name: () => member?.display_name,
    participants: () => directory,
  };
})();
