(() => {
  const copy = new URLSearchParams(window.location.search);
  document.documentElement.lang = copy.get('lang');
  for (const id of ['title', 'detail', 'retry']) document.getElementById(id).textContent = copy.get(id);
  document.getElementById('retry').focus();
})();
