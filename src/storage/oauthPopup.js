/**
 * Opens an OAuth 2.0 popup window and resolves with the callback query/hash params.
 */
export function openOAuthPopup(url, expectedState) {
  return new Promise((resolve, reject) => {
    const popup = window.open(url, 'glasslinks_oauth', 'width=500,height=640');
    if (!popup) {
      reject(new Error('Popup blocked by browser'));
      return;
    }

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      clearInterval(timer);
    };

    const onMessage = (event) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type !== 'glasslinks_oauth_callback') return;
      if (event.data.state !== expectedState) return;
      cleanup();
      if (event.data.error) {
        reject(new Error(event.data.error));
      } else {
        resolve(event.data.params);
      }
    };

    window.addEventListener('message', onMessage);
    const timer = setInterval(() => {
      if (popup.closed) {
        cleanup();
        reject(new Error('Authentication canceled'));
      }
    }, 400);
  });
}
