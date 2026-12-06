import assert from 'node:assert/strict'

export async function checkMotion(page) {
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.getByTitle('重播启动动画').click()
  await page.locator('.splash-overlay.anim-play .dm-dot').first().waitFor({state:'attached'})
  await page.locator('.splash-overlay').click()
  await page.locator('.splash-overlay').waitFor({state:'detached'})
  const spring=await page.evaluate(async()=>{
    const nav=document.getElementById('mainNavSeg'),slider=nav.querySelector('.spring-thumb');
    const until=()=>new Promise(r=>requestAnimationFrame(r));
    nav.querySelectorAll('button')[4].click();await until();await until();
    const first=slider.getAnimations().find(a=>a.transitionProperty==='transform');
    // A real change in the tab bar content box forces its ResizeObserver to run.
    nav.style.paddingRight='12px';await until();await until();
    const same=slider.getAnimations().includes(first);
    const duration=first?.effect?.getTiming().duration;nav.style.removeProperty('padding-right');
    return {same,duration,curve:getComputedStyle(slider).transitionTimingFunction};
  })
  assert.ok(spring.same && spring.duration===320, JSON.stringify(spring))
  await page.getByRole('button',{name:'设置',exact:true}).click()
  assert.equal(await page.locator('#mainNavSeg .spring-thumb').isHidden(),true)
  const radial=await page.evaluate(async()=>{
    const button=document.querySelector('.theme-switch'),r=button.getBoundingClientRect(),x=Math.round(r.left+12),y=Math.round(r.top+10);
    button.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:x,clientY:y}));button.click();
    for(let i=0;i<35;i++){await new Promise(r=>requestAnimationFrame(r));
      const anim=document.getAnimations().find(a=>a.effect?.getKeyframes?.().some(k=>typeof k.clipPath==='string'&&k.clipPath.includes('circle(')));
      if(anim)return {duration:anim.effect.getTiming().duration,curve:anim.effect.getTiming().easing,first:anim.effect.getKeyframes()[0].clipPath,x,y};
    }
    return null;
  })
  assert.equal(radial?.duration,400);assert.equal(radial.curve,'ease-out')
  assert.ok(radial.first.includes(radial.x+'px '+radial.y+'px'))
  await page.waitForTimeout(450)
  await page.locator('.queue-toggle-btn').click()
  const drawer=await page.locator('.queue-drawer.open').evaluate(e=>getComputedStyle(e).animationDuration)
  assert.equal(drawer,'0.18s')
  await page.keyboard.press('Escape')
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.getByTitle('重播启动动画').click();await page.locator('.splash-overlay').waitFor({state:'detached',timeout:900})
  const reduced=await page.evaluate(async()=>{const before=document.documentElement.dataset.theme;document.querySelector('.theme-switch').click();await new Promise(r=>setTimeout(r,70));return {changed:before!==document.documentElement.dataset.theme,radial:document.getAnimations().some(a=>a.effect?.getKeyframes?.().some(k=>k.clipPath?.includes('circle(')))};})
  assert.equal(reduced.changed,true);assert.equal(reduced.radial,false)
  return {splashClick:true,spring,radial,drawer,reduced}
}

