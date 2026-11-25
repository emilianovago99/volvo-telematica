// Tema telematica: comportamiento del panel de presentación.
//  1. Botón para pausar la animación (WCAG 2.2.2). La preferencia se recuerda en este navegador.
//  2. Al pulsar "Entrar" (o Enter), faros y escape se encienden y el autobús arranca por su calle; el
//     formulario se envía cuando termina la animación (≈ 1.2 s). Sin animación (reducir movimiento o
//     pausada) se envía de inmediato.
//  3. Si la página vuelve con un error (p. ej. contraseña incorrecta), la escena aparece detenida
//     —"no arrancamos"— hasta que el usuario vuelve a escribir.
(function () {
  var CLAVE = "tc-hero-pausado";
  var SALIDA_MAX_MS = 1700; // por si animationend no llega (pestaña en segundo plano, etc.)

  function iniciar() {
    var hero = document.querySelector(".tc-hero");
    if (!hero) return;
    configurarPausa(hero);
    configurarDetenido(hero);
    configurarSalida(hero);
  }

  function configurarPausa(hero) {
    var boton = hero.querySelector(".tc-hero__pause");
    if (!boton) return;
    var texto = boton.querySelector(".tc-hero__pause-text");

    function aplicar(pausado) {
      hero.classList.toggle("tc-paused", pausado);
      boton.setAttribute("aria-pressed", pausado ? "true" : "false");
      if (texto) texto.textContent = pausado ? boton.dataset.reanudar : boton.dataset.pausar;
    }

    var guardado = false;
    try {
      guardado = window.localStorage.getItem(CLAVE) === "1";
    } catch (e) {}
    aplicar(guardado);

    boton.addEventListener("click", function () {
      var pausado = !hero.classList.contains("tc-paused");
      aplicar(pausado);
      try {
        window.localStorage.setItem(CLAVE, pausado ? "1" : "0");
      } catch (e) {}
    });
  }

  function configurarDetenido(hero) {
    var hayError = document.querySelector(
      '[id^="input-error-"]:not([id^="input-error-client"]), .pf-v5-c-alert.pf-m-danger, .pf-v5-c-alert.pf-m-error'
    );
    if (!hayError) return;
    hero.classList.add("tc-detenido");
    var form = document.getElementById("kc-form-login");
    if (!form) return;
    form.addEventListener(
      "input",
      function () {
        hero.classList.remove("tc-detenido");
      },
      { once: true }
    );
  }

  function configurarSalida(hero) {
    var form = document.getElementById("kc-form-login");
    var vehiculo = hero.querySelector(".tc-hero__vehicle");
    if (!form || !vehiculo) return;
    var aviso = hero.querySelector(".tc-hero__status");
    var enviando = false;

    form.addEventListener("submit", function (evento) {
      if (enviando) return;
      enviando = true;

      var boton = document.getElementById("kc-login");
      var textoBoton = aviso && aviso.dataset.boton;
      if (boton && textoBoton) {
        if (boton.tagName === "INPUT") boton.value = textoBoton;
        else boton.textContent = textoBoton;
      }
      if (aviso) aviso.textContent = aviso.dataset.texto || "";

      var sinMovimiento =
        hero.classList.contains("tc-paused") ||
        (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) ||
        getComputedStyle(hero).display === "none";
      if (sinMovimiento) return; // envío normal, sin esperar

      evento.preventDefault();
      hero.classList.remove("tc-detenido");
      hero.classList.add("tc-saliendo");

      var hecho = false;
      function enviar() {
        if (hecho) return;
        hecho = true;
        HTMLFormElement.prototype.submit.call(form);
      }
      vehiculo.addEventListener("animationend", function (e) {
        if (e.animationName === "tc-arranque") enviar();
      });
      window.setTimeout(enviar, SALIDA_MAX_MS);
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar);
  else iniciar();
})();
