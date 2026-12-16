// src/js/components/toast.js

window.Toast = {
  init() {
    const root=document.getElementById('toast-container')||document.createElement('div');
    root.id='toast-container';
    root.popover='manual';
    root.setAttribute('aria-live','polite');
    if(!root.isConnected)document.body.append(root);
    this.container=root;
  },
  clear(){
    this.container?.replaceChildren();
    if(this.container?.matches(':popover-open'))this.container.hidePopover();
  },
  show(title, message, typeOrAvatar = null, duration = 4000, task=false) {
    if(task===true&&!window.Notices?.add(title,message,'transfer',{},false))return;
    if (!this.container) this.init();
    const prefs=window.store?.getState()?.settings;
    const get=(key,def)=>window.orbitAPI.dbGetSetting('locallink.'+key,def);
    if(prefs?.notifyDnd)return;
    if(task&&get('systemNotifications',false)&&!document.hasFocus()){
      window.orbitAPI.send('ll-task-notification',{title,message});
    }
    if(get('notificationSound',false)&&Date.now()-(this.lastSound||0)>1000){
      this.lastSound=Date.now();
      window.NotificationSound?.play({volume:45,type:'gentle'});
    }
    if(!get('transferNotifications',true))return;
    while(this.container.childElementCount>=3)this.container.firstElementChild.remove();
    if(!this.container.matches(':popover-open'))this.container.showPopover();
    var avatarUrl = null;
    var icon = 'bell';
    if (typeOrAvatar && typeof typeOrAvatar === 'string') {
      if (typeOrAvatar.startsWith('http') || typeOrAvatar.startsWith('data:')) {
        avatarUrl = typeOrAvatar;
      } else {
        var icons = { info: 'info', success: 'check-circle', warning: 'alert-triangle', error: 'alert-circle' };
        icon = icons[typeOrAvatar] || 'bell';
      }
    }

    var toast = document.createElement('div');
    toast.style.cssText = 'background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:12px;box-shadow:var(--shadow-xl);padding:16px;display:flex;align-items:center;gap:16px;width:100%;box-sizing:border-box;pointer-events:auto;transform:translateX(120%);transition:transform 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275), opacity 0.3s ease;opacity:0;';

    var avatarHtml = avatarUrl
      ? '<img src="' + window.Sanitize.escapeHtml(avatarUrl) + '" style="width:40px;height:40px;border-radius:50%;object-fit:cover;">'
      : '<div style="width:40px;height:40px;border-radius:50%;background:var(--bg-hover);display:flex;align-items:center;justify-content:center;color:var(--text-secondary);"><i data-lucide="' + icon + '" style="width:20px;"></i></div>';

    var escapedTitle = window.Sanitize.escapeHtml(title);
    var escapedMessage = window.Sanitize.escapeHtml(String(message));

    toast.innerHTML =
      avatarHtml +
      '<div style="flex:1;min-width:0;overflow-wrap:anywhere;">' +
        '<div style="font-weight:600;font-size:14px;color:var(--text-primary);margin-bottom:4px;">' + escapedTitle + '</div>' +
        '<div style="font-size:13px;color:var(--text-secondary);line-height:1.4;">' + escapedMessage + '</div>' +
      '</div>' +
      '<button class="toast-close" style="color:var(--text-muted);padding:4px;"><i data-lucide="x" style="width:16px;"></i></button>';

    this.container.appendChild(toast);
    lucide.createIcons({ root: toast });

    // Animate in
    requestAnimationFrame(function() {
      toast.style.transform = 'translateX(0)';
      toast.style.opacity = '1';
    });

    var isDismissed = false;
    var dismiss = function() {
      if (isDismissed) return;
      isDismissed = true;
      toast.style.transform = 'translateX(120%)';
      toast.style.opacity = '0';
      setTimeout(function() {
        const parent=toast.parentNode;
        toast.remove();
        if(parent&&!parent.childElementCount&&parent.matches(':popover-open'))parent.hidePopover();
      }, 300);
    };

    toast.querySelector('.toast-close').ariaLabel=window.LocalSendPanel?.text('關閉','关闭','Close')||'Close';
    toast.querySelector('.toast-close').addEventListener('click', dismiss);
    
    if (duration > 0) {
      setTimeout(dismiss, duration);
    }
  }
};
