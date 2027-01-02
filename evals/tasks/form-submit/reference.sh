cd /workspace/signup
sed -i '/    const name = await/i\    try {
 /    button.disabled = false;/c\    } catch { message.textContent = "Save failed"; } finally { button.disabled = false; }' index.html
