delete from observations
where source='workout' and metric in ('strict-pull-up','push-up','strict-pull-ups','consecutive-push-ups')
  and protocol in ('estimated-v1','tested-v1');
