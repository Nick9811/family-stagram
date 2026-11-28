'use strict';

window.FAMILY_BACKEND = (() => {
  const get = (id) => document.getElementById(id);
  const config = window.FAMILY_CONFIG;
  const mediaTypes = new Map([
    ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['image/gif', 'gif'],
    ['video/mp4', 'mp4'], ['video/webm', 'webm'], ['video/quicktime', 'mov'],
  ]);
  const signed = new Map();
  let client;
  let member;
  let applyPosts;
  const storage = () => client.storage.from('family-media');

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
    const [posts, comments, likes] = await Promise.all([
      rows('posts', 'id,author_id,created_at,caption,media_path,media_kind,members(display_name)', 'created_at', 'id'),
      rows('comments', 'id,post_id,body,members(display_name)', 'created_at', 'id'),
      rows('likes', 'post_id,member_id', 'post_id', 'member_id'),
    ]);
    const mapped = new Map(posts.map((post) => [post.id, {
      id: post.id, authorId: post.author_id, author: post.members.display_name, own: post.author_id === member.id,
      date: post.created_at, caption: post.caption, mediaPath: post.media_path, kind: post.media_kind,
      comments: [], liked: false, likes: 0,
    }]));
    for (const comment of comments) {
      mapped.get(comment.post_id)?.comments.push({ author: comment.members.display_name, body: comment.body });
    }
    for (const like of likes) {
      const post = mapped.get(like.post_id);
      if (!post) continue;
      if (like.member_id === member.id) post.liked = true;
      else post.likes++;
    }
    applyPosts([...mapped.values()].reverse());
  }

  async function start(onPosts) {
    applyPosts = onPosts;
    const feedback = get('account-feedback');
    if (!config?.url || !config?.publishableKey || !window.supabase) {
      feedback.textContent = '관리자가 앨범 연결을 설정하면 로그인할 수 있어요.';
      return;
    }
    try {
      client = window.supabase.createClient(config.url, config.publishableKey);
    } catch {
      feedback.textContent = '앨범 연결 설정을 확인해 주세요.';
      return;
    }
    const form = get('sign-in');
    const signup = get('sign-up');
    const toggleSignup = get('toggle-signup');
    const checkApproval = get('check-approval');
    const signIn = form.querySelector('button');
    const logout = get('sign-out');
    const reload = get('refresh-family');
    async function openSession(session) {
      logout.hidden = !session;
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
        member = await unwrap(client.from('members').select('id,display_name').eq('id', session.user.id).maybeSingle());
        if (!member) {
          feedback.textContent = '관리자 승인 대기 중입니다. 승인되면 가족 게시물을 볼 수 있어요.';
          checkApproval.hidden = false;
          return;
        }
        await refresh();
        get('account').hidden = true;
        get('family-layout').hidden = false;
        reload.hidden = false;
      } catch {
        feedback.textContent = '앨범을 불러오지 못했어요. 페이지를 새로고침해 주세요.';
      }
    }
    toggleSignup.onclick = () => {
      const showSignup = signup.hidden;
      signup.hidden = !showSignup;
      form.hidden = showSignup;
      toggleSignup.textContent = showSignup ? '로그인으로 돌아가기' : '회원가입';
      feedback.textContent = showSignup ? '가입한 뒤 관리자가 승인하면 앨범을 볼 수 있어요.' : '';
    };
    signup.onsubmit = async (event) => {
      event.preventDefault();
      const submit = signup.querySelector('button');
      const displayName = signup.elements.displayName.value.trim();
      if (!displayName) {
        feedback.textContent = '표시 이름을 입력해 주세요.';
        return;
      }
      submit.disabled = true;
      toggleSignup.disabled = true;
      feedback.textContent = '가입을 요청하는 중…';
      try {
        const { session } = await unwrap(client.auth.signUp({
          email: signup.elements.email.value.trim(),
          password: signup.elements.password.value,
          options: { data: { display_name: displayName }, emailRedirectTo: location.origin + location.pathname },
        }));
        signup.reset();
        await openSession(session);
        if (!session) feedback.textContent = '이메일의 확인 링크를 누른 뒤 로그인해 주세요. 가입 확인 후에는 관리자 승인이 필요합니다.';
      } catch (error) {
        feedback.textContent = error.code === 'signup_disabled'
          ? '현재 가입 접수를 준비 중이에요.'
          : '가입하지 못했어요. 이메일과 비밀번호를 확인하고 다시 시도해 주세요.';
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
        const { session } = await unwrap(client.auth.signInWithPassword({
          email: form.elements.email.value.trim(), password: form.elements.password.value,
        }));
        form.reset();
        await openSession(session);
      } catch {
        feedback.textContent = '로그인하지 못했어요. 이메일과 비밀번호를 확인해 주세요.';
      } finally { signIn.disabled = false; }
    };
    logout.onclick = async () => {
      logout.disabled = true;
      try {
        await unwrap(client.auth.signOut({ scope: 'local' }));
        location.reload();
      } catch {
        if (get('account').hidden) get('account-action-feedback').textContent = '로그아웃하지 못했어요.';
        else feedback.textContent = '로그아웃하지 못했어요.';
      } finally { logout.disabled = false; }
    };
    reload.onclick = async () => {
      reload.disabled = true;
      const status = get('account-action-feedback');
      status.textContent = '불러오는 중…';
      try { await refresh(); status.textContent = ''; }
      catch { status.textContent = '피드를 새로고침하지 못했어요.'; }
      finally { reload.disabled = false; }
    };
    try {
      const { session } = await unwrap(client.auth.getSession());
      await openSession(session);
    } catch {
      feedback.textContent = '앨범 연결이 끊겼어요. 페이지를 새로고침해 주세요.';
    }
  }

  async function media(path) {
    const saved = signed.get(path);
    if (saved && saved.until > Date.now()) return saved.pending;
    const pending = unwrap(storage().createSignedUrl(path, 900)).then((data) => data.signedUrl);
    signed.set(path, { pending, until: Date.now() + 12 * 60 * 1000 });
    try { return await pending; }
    catch (error) {
      if (signed.get(path)?.pending === pending) signed.delete(path);
      throw error;
    }
  }

  async function publish(draft) {
    const extension = mediaTypes.get(draft.blob.type);
    if (!extension) {
      throw { userMessage: '사진은 JPG, PNG, WebP, GIF, 동영상은 MP4, WebM, MOV로 올려주세요.' };
    }
    const mediaPath = member.id + '/' + draft.id + '.' + extension;
    await unwrap(storage().upload(mediaPath, draft.blob, { contentType: draft.blob.type, cacheControl: '0' }));
    let row;
    try {
      row = await unwrap(client.from('posts').insert({
        id: draft.id, author_id: member.id, caption: draft.caption, media_path: mediaPath, media_kind: draft.kind,
      }).select('created_at').single());
    } catch (error) {
      if (/^[0-9A-Z]{5}$/.test(error.code || '')) await storage().remove([mediaPath]);
      throw error;
    }
    const { blob, ...post } = draft;
    return { ...post, mediaPath, authorId: member.id, date: row.created_at };
  }

  async function remove(post) {
    await unwrap(client.from('posts').delete().eq('id', post.id).select('id').single());
    signed.delete(post.mediaPath);
    const { error } = await storage().remove([post.mediaPath]);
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

  function comment(postId, body) {
    return unwrap(client.from('comments').insert({ post_id: postId, author_id: member.id, body }));
  }

  return { start, media, publish, remove, like, comment, name: () => member?.display_name };
})();
