(() => {
  const examples = {
    cron:['*/15 * * * *'], raid:['6','4'], cidr:['10.20.0.1','22'], chmod:['644','notes.txt'], transfer:['50','500'],
    encode:['Hello, 世界！'],minify:['{"name":"dosbat","items":[1,2,3]}']
  };
  for (const pane of document.querySelectorAll('.radar [data-view-pane]')) {
    const view=pane.dataset.viewPane;
    const form=pane.querySelector('form');
    const devId={encode:'dev-encode',minify:'dev-fmt'}[view];
    if ((!form && !devId) || view==='shorturl') continue;
    const fields=devId ? [document.getElementById(devId+'-in')] :
      [...form.querySelectorAll('input:not([type=checkbox],[type=radio],[type=hidden],[readonly]), textarea:not([readonly])')];
    if(!fields.length) continue;
    const controls=document.createElement('div');
    controls.className='tool-input-actions';
    (form || pane.querySelector('.wb-actions')).after(controls);
    const output=devId ? document.getElementById(devId+'-out') :
      pane.querySelector('#radar-'+view+'-result, .wb-result, .wb-out');
    function add(label, action) {
      const button=document.createElement('button');
      button.type='button';
      button.textContent=label;
      button.onclick=()=>{
        if(output) {
          if(devId) output.value='';
          else output.replaceChildren();
        }
        const csv=pane.querySelector('[data-wb-csv]');
        if(csv) csv.hidden=true;
        if(devId) document.getElementById(devId+'-status').textContent='';
        if(action==='clear') {
          for(const field of fields) field.value='';
        } else {
          if(form) form.reset();
          else {
            fields[0].value=fields[0].defaultValue;
            pane.querySelector('select').selectedIndex=0;
          }
          if(action==='example') fields.forEach((field,i)=>field.value=sample[i] ?? field.defaultValue);
          if (form && view!=='solar' && ['calc','finance','electric'].includes(pane.closest('.radar').dataset.radarKey)) form.requestSubmit();
        }
        fields[0].focus({preventScroll:true});
      };
      controls.append(button);
    }
    const sample=examples[view] || fields.map(field=>field.defaultValue);
    if(sample.some(Boolean)) add('填入示例','example');
    add('清空','clear');
    add('重置','reset');
  }
})();
