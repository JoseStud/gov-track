export default function MethodologyPage() {
  return (
    <main>
      <header className="page-head"><p className="eyebrow">TRANSPARENCIA</p><h1>Metodología</h1><p>Cómo se construye y qué límites tiene este archivo.</p></header>
      <article className="prose">
        <h2>Fuentes</h2><p>El archivo observa publicaciones oficiales de Cámara, Senado, Asamblea de Bolívar y Concejo de Cartagena. Cada registro conserva el vínculo al documento o video original.</p>
        <h2>Extracción</h2><p>Los PDFs con texto se procesan directamente. Los documentos escaneados pasan por OCR y se identifican como tales. Las transcripciones usan subtítulos publicados cuando existen y Whisper como respaldo.</p>
        <h2>Resúmenes</h2><p>Los resúmenes se generan automáticamente y pueden contener errores. Su función es orientar la lectura; nunca reemplazan la fuente oficial.</p>
        <h2>Independencia</h2><p>Congreso Watch es un archivo cívico independiente y no representa ni está afiliado a los cuerpos monitoreados.</p>
      </article>
    </main>
  );
}

