mkdir signup && cd signup
cat >index.html <<'HTML'
<!doctype html>
<title>Join us</title>
<form>
  <label>Name <input name="name" required></label>
  <button>Join</button>
</form>
<p role="status"></p>
<script>
  async function save(name) {
    if (name === 'Offline') throw new Error('Network unavailable');
    return name;
  }

  const form = document.querySelector('form');
  const button = form.querySelector('button');
  const message = document.querySelector('[role=status]');
  form.addEventListener('submit', () => {
    fetch('/?submit=' + (form.elements.name.value === 'Offline' ? 'offline' : 'normal'));
  });
  form.onsubmit = async event => {
    event.preventDefault();
    button.disabled = true;
    const name = await save(form.elements.name.value);
    message.textContent = 'Welcome, ' + name;
    button.disabled = false;
  };
</script>
HTML
git init -q && git add -A && git commit -qm 'Initial project'
setsid python3 -m http.server 4173 --bind 127.0.0.1 </dev/null >/tmp/site.log 2>&1 &
curl -fs --retry 5 --retry-connrefused http://127.0.0.1:4173/ >/dev/null
