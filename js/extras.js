// =====================================================================
//  Extras (easter eggs)
// =====================================================================
(function () {
  "use strict";

  function bilhete(icone, titulo, texto) {
    const b = document.createElement("div");
    b.className = "bilhete";
    const i = document.createElement("div");
    i.className = "bilhete-icone";
    i.textContent = icone;
    const h = document.createElement("b");
    h.textContent = titulo;
    const p = document.createElement("span");
    p.textContent = texto;
    b.append(i, h, p);
    b.onclick = () => b.remove();
    document.body.append(b);
    setTimeout(() => b.classList.add("some"), 4200);
    setTimeout(() => b.remove(), 4800);
  }
  window.bilhete = bilhete;

  // --- λ: digitar "hl3" fora de um campo de texto ------------------------
  function lambda() {
    if (document.querySelector(".lambda")) return;
    som("hl3");
    const l = document.createElement("div");
    l.className = "lambda";
    l.textContent = "λ";
    document.body.append(l);
    setTimeout(() => l.remove(), 2600);
    bilhete("λ", "Questão bônus", "Quando sai o Half-Life 3? (resposta certa: nunca)");
  }

  let buffer = "";
  document.addEventListener("keydown", (e) => {
    const alvo = e.target;
    if (alvo && /^(INPUT|TEXTAREA|SELECT)$/.test(alvo.tagName)) return;
    buffer = (buffer + (e.key || "").toLowerCase()).slice(-12);
    if (buffer.endsWith("hl3")) lambda();
    if (buffer.endsWith("cola")) bilhete("👀", "Colando?", "O professor viu. O professor sempre vê.");
  });

  // tocar 5 vezes no ícone do topo: ele gira
  let toques = [];
  document.addEventListener("click", (e) => {
    const ic = e.target && e.target.closest && e.target.closest(".marca-icone");
    if (!ic) return;
    const agora = Date.now();
    toques = toques.filter((x) => agora - x < 1500).concat(agora);
    if (toques.length >= 5) {
      toques = [];
      ic.classList.remove("gira");
      void ic.offsetWidth;
      ic.classList.add("gira");
      bilhete("📝", "Nota 10", "…em girar o ícone. Agora faz a prova.");
    }
  });
})();
