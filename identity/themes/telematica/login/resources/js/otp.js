// Tema telematica: tiempo límite para escribir el código de verificación (2FA).
//
// En la página del código (login-otp) se muestra una cuenta regresiva. Al llegar a 0 se bloquea el
// formulario y se reinicia el inicio de sesión: hay que volver a escribir la contraseña.
// El límite real lo impone el servidor (accessCodeLifespanLogin del realm); esto es el aviso visible.
(function () {
  function iniciar() {
    var form = document.getElementById("kc-otp-login-form");
    if (!form) return;
    var datos = document.body.dataset;
    var total = parseInt(datos.tcOtpSegundos || "120", 10);
    var reiniciar = datos.tcReiniciar;
    if (!total || total < 10) return;

    var caja = document.createElement("div");
    caja.className = "tc-otp-timer";
    caja.setAttribute("role", "timer");
    caja.innerHTML =
      '<div class="tc-otp-timer__fila"><span class="tc-otp-timer__texto"></span>' +
      '<span class="tc-otp-timer__reloj" aria-hidden="true"></span></div>' +
      '<div class="tc-otp-timer__barra" aria-hidden="true"><span></span></div>' +
      '<p class="tc-otp-timer__aviso" aria-live="assertive"></p>';
    var acciones = form.querySelector("#kc-form-buttons, .pf-v5-c-form__actions, button[type=submit]");
    var antesDe = acciones && acciones.closest ? acciones.closest(".pf-v5-c-form__group, #kc-form-buttons") || acciones : null;
    if (antesDe && antesDe.parentNode === form) form.insertBefore(caja, antesDe);
    else form.appendChild(caja);

    var texto = caja.querySelector(".tc-otp-timer__texto");
    var reloj = caja.querySelector(".tc-otp-timer__reloj");
    var barra = caja.querySelector(".tc-otp-timer__barra span");
    var aviso = caja.querySelector(".tc-otp-timer__aviso");
    texto.textContent = datos.tcOtpTexto || "Tiempo para escribir el código";

    // Si la página volvió por un código incorrecto, el tiempo sigue corriendo (no se reinicia).
    var CLAVE = "tc-otp-fin";
    var fin = Date.now() + total * 1000;
    var hayError = document.querySelector('[id^="input-error-"]:not([id^="input-error-client"]), .pf-v5-c-alert.pf-m-danger, .pf-v5-c-alert.pf-m-error');
    try {
      var previo = parseInt(window.sessionStorage.getItem(CLAVE) || "0", 10);
      if (hayError && previo > Date.now() && previo - Date.now() <= total * 1000) fin = previo;
      window.sessionStorage.setItem(CLAVE, String(fin));
    } catch (e) {}
    var avisado = false;
    var enviando = false;
    form.addEventListener("submit", function (e) {
      if (Date.now() >= fin) e.preventDefault();
      else enviando = true;
    });

    function mmss(s) {
      var m = Math.floor(s / 60);
      var r = s % 60;
      return m + ":" + (r < 10 ? "0" : "") + r;
    }

    function tic() {
      var quedan = Math.max(0, Math.ceil((fin - Date.now()) / 1000));
      reloj.textContent = mmss(quedan);
      barra.style.transform = "scaleX(" + quedan / total + ")";
      caja.classList.toggle("tc-otp-timer--poco", quedan <= 20);
      // Aviso a lectores de pantalla solo en momentos clave (no cada segundo).
      if (quedan === 30 && !avisado) {
        avisado = true;
        aviso.textContent = datos.tcOtpPoco || "Quedan 30 segundos.";
      }
      if (quedan > 0) return;

      window.clearInterval(intervalo);
      if (enviando) return;
      caja.classList.add("tc-otp-timer--agotado");
      aviso.textContent = datos.tcOtpAgotado || "Se agotó el tiempo. Vuelve a iniciar sesión.";
      Array.prototype.forEach.call(form.querySelectorAll("input, button"), function (el) {
        if (el.type !== "hidden") el.disabled = true;
      });
      if (reiniciar) window.setTimeout(function () { window.location.href = reiniciar; }, 2500);
    }

    var intervalo = window.setInterval(tic, 250);
    tic();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar);
  else iniciar();
})();
