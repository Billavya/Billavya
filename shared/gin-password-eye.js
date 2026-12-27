/*
 * Show / hide eye on every password field on ginapp.ca.
 *
 * Any page that loads this script gets an eye button inside each
 * <input type="password">, including fields added later (a reset-password
 * step, a re-rendered form). Tapping it shows the password as text and
 * tapping again hides it; focus and the caret stay in the field.
 */
(function () {
  "use strict";

  var EYE =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
    '<path d="M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7-10-7-10-7Z" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>' +
    '<circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="1.9"/>' +
    '<path class="pw-eye-slash" d="M4 20 20 4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>';

  function addStyles() {
    if (document.getElementById("gin-password-eye-css")) return;
    var css = document.createElement("style");
    css.id = "gin-password-eye-css";
    css.textContent =
      ".pw-wrap{position:relative;display:block}" +
      ".pw-wrap>input{width:100%;padding-right:46px !important}" +
      ".pw-eye{position:absolute;top:50%;right:4px;transform:translateY(-50%);width:40px;height:40px;" +
      "display:flex;align-items:center;justify-content:center;border:0;background:none;cursor:pointer;" +
      "color:#7A5560;border-radius:10px;padding:0}" +
      ".pw-eye:hover{color:#4A1620}" +
      ".pw-eye:focus-visible{outline:2px solid #FF7A1A;outline-offset:1px}" +
      ".pw-eye[aria-pressed=true] .pw-eye-slash{display:none}";
    document.head.appendChild(css);
  }

  function enhance(input) {
    if (input.dataset.pwEye) return;
    input.dataset.pwEye = "1";
    var wrap = document.createElement("span");
    wrap.className = "pw-wrap";
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);

    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pw-eye";
    btn.setAttribute("aria-label", "Show password");
    btn.setAttribute("aria-pressed", "false");
    btn.innerHTML = EYE;
    btn.addEventListener("mousedown", function (e) {
      e.preventDefault(); // keep focus in the field
    });
    btn.addEventListener("click", function () {
      var show = input.type === "password";
      var start = input.selectionStart;
      var end = input.selectionEnd;
      input.type = show ? "text" : "password";
      btn.setAttribute("aria-pressed", String(show));
      btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
      if (document.activeElement === input && start != null) {
        try {
          input.setSelectionRange(start, end);
        } catch (e) {}
      }
    });
    wrap.appendChild(btn);
  }

  function scan(root) {
    var list = (root || document).querySelectorAll('input[type="password"]');
    for (var i = 0; i < list.length; i++) enhance(list[i]);
  }

  function start() {
    addStyles();
    scan(document);
    new MutationObserver(function () {
      scan(document);
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
