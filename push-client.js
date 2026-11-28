'use strict';

window.FAMILY_PUSH = (() => {
  const get = (id) => document.getElementById(id);
  let registration;
  let client;

  async function initialize(authenticatedClient) {
    client = authenticatedClient;
    const toggle = get('toggle-push');
    const status = get('push-status');
    let subscription;
    let pushKey;
    toggle.hidden = false;
    toggle.disabled = true;
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      status.textContent = 'Safari에서 홈 화면에 추가한 앱이나 알림을 지원하는 브라우저에서 열어 주세요.';
      return;
    }
    try {
      const { data, error } = await client.rpc('family_push_public_key');
      if (error || !data) {
        status.textContent = '휴대폰 알림 서버를 설정 중이에요.';
        return;
      }
      pushKey = data;
      await navigator.serviceWorker.register('push-worker.js');
      registration = await navigator.serviceWorker.ready;
    } catch {
      status.textContent = '휴대폰 알림을 준비하지 못했어요. 새로고침해 주세요.';
      return;
    }
    async function updateButton() {
      subscription = await registration.pushManager.getSubscription();
      toggle.textContent = subscription ? '이 휴대폰에서 푸시 끄기' : '이 휴대폰에서 푸시 켜기';
      status.textContent = subscription ? '이 기기에 새 게시물과 댓글 알림을 보내요.' : '';
    }
    toggle.onclick = async () => {
      toggle.disabled = true;
      try {
        if (subscription) {
          await disable();
        } else {
          const enabled = await Notification.requestPermission();
          if (enabled !== 'granted') {
            status.textContent = '휴대폰 또는 브라우저 설정에서 알림을 허용해 주세요.';
            return;
          }
          const key = pushKey.replace(/-/g, '+').replace(/_/g, '/');
          const bytes = Uint8Array.from(atob(key.padEnd(Math.ceil(key.length / 4) * 4, '=')), (char) => char.charCodeAt(0));
          const created = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
          const { error } = await client.rpc('register_family_push', { subscription: created.toJSON() });
          if (error) {
            await created.unsubscribe();
            throw error;
          }
        }
        await updateButton();
      } catch {
        status.textContent = '휴대폰 알림 설정을 저장하지 못했어요. 다시 시도해 주세요.';
      } finally { toggle.disabled = false; }
    };
    try { await updateButton(); toggle.disabled = false; }
    catch { status.textContent = '휴대폰 알림 상태를 확인하지 못했어요.'; }
  }

  async function disable() {
    if (!registration || !client) return;
    const subscription = await registration.pushManager.getSubscription();
    if (!subscription) return;
    try {
      await client.rpc('remove_family_push', { registered_endpoint: subscription.endpoint });
    } finally {
      await subscription.unsubscribe();
    }
  }

  return { initialize, disable };
})();
