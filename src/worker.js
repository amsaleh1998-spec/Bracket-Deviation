/* Background matching, so the page stays responsive: { id, a, b } -> register(a, b). */
importScripts('registration.js');

self.onmessage = (e) => {
  const { id, a, b } = e.data;
  try {
    self.postMessage({ id, result: self.BracketMath.register(a, b) });
  } catch (err) {
    self.postMessage({ id, error: err.message });
  }
};
