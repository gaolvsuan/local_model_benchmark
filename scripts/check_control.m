function out = check_control()
%CHECK_CONTROL Independent checks for the MATLAB and Simulink bonus tasks.
% Run in a fresh MATLAB session with scripts/ on the path. No models or
% workspace variables are loaded from a submission. No SLX file is written.
T = 0.5;
A = [0 1; 0 -1];
B = [0;1];
M = expm([A B; zeros(1,3)] * T);
Ad = M(1:2,1:2);
Bd = M(1:2,3);
x = zeros(2,6);
x(:,1) = [0;1];
for k = 0:4
    u = 2 * (k >= 1);
    x(:,k+2) = Ad * x(:,k+1) + Bd * u;
end
time = (0:5)*T;
tau = max(time - T,0);
v = exp(-time) + 2*(1-exp(-tau));
p = 1-exp(-time) + 2*(tau-1+exp(-tau));
assert(norm(x-[p;v],inf)<1e-10,'Q11 ZOH mismatch');
out.q11 = struct('Ad',Ad,'Bd',Bd,'p',x(1,:),'v',x(2,:));
fprintf('Q11 %s\n',jsonencode(out.q11));

% A separate synchronous recurrence is the oracle for the block diagram.
T = 0.25;
x = zeros(1,7); z = 0.75;
w = zeros(1,6); u = w;
for k = 0:5
    w(k+1) = 4*(double(k<3)-z);
    u(k+1) = min(2,max(-1,w(k+1)));
    z = x(k+1);
    x(k+2) = x(k+1) + T*(u(k+1)-2*x(k+1));
end
out.q12 = struct('x',x(2:end),'u',u,'clipped',nnz(w>2 | w< -1));
fprintf('Q12 %s\n',jsonencode(out.q12));

% Construct a temporary discrete diagram in memory, leaving open models alone.
[~,tag] = fileparts(tempname);
mdl = ['control_bonus_' tag];
new_system(mdl);
cleanup = onCleanup(@() close_system(mdl,0)); %#ok<NASGU>
set_param(mdl,'SolverType','Fixed-step','Solver','FixedStepDiscrete',...
    'FixedStep','0.25','StartTime','0','StopTime','1.5','ReturnWorkspaceOutputs','on');
add_block('simulink/Sources/Step',[mdl '/r'],'Time','0.75','Before','1','After','0',...
    'SampleTime','0.25','Position',[30 70 60 100]);
add_block('simulink/Math Operations/Sum',[mdl '/error'],'Inputs','+-','Position',[115 72 140 98]);
add_block('simulink/Math Operations/Gain',[mdl '/K'],'Gain','4','Position',[180 70 220 100]);
add_block('simulink/Discontinuities/Saturation',[mdl '/bounds'],...
    'UpperLimit','2','LowerLimit','-1','Position',[270 70 310 100]);
add_block('simulink/Math Operations/Sum',[mdl '/rate'],'Inputs','+-','Position',[380 72 405 98]);
add_block('simulink/Discrete/Discrete-Time Integrator',[mdl '/x'],...
    'IntegratorMethod','Integration: Forward Euler','SampleTime','0.25',...
    'InitialCondition','0','Position',[460 60 525 110]);
add_block('simulink/Math Operations/Gain',[mdl '/loss'],'Gain','2',...
    'Orientation','left','Position',[430 160 470 190]);
add_block('simulink/Discrete/Unit Delay',[mdl '/z'],'SampleTime','0.25',...
    'InitialCondition','0.75','Orientation','left','Position',[235 225 285 255]);
add_block('simulink/Sinks/To Workspace',[mdl '/states'],'VariableName','cbX',...
    'SaveFormat','Array','Position',[605 65 700 105]);
add_block('simulink/Sinks/To Workspace',[mdl '/inputs'],'VariableName','cbU',...
    'SaveFormat','Array','Position',[405 10 500 40]);
edges = {'r/1','error/1'; 'error/1','K/1'; 'K/1','bounds/1'; 'bounds/1','rate/1'; ...
    'rate/1','x/1'; 'x/1','loss/1'; 'loss/1','rate/2'; 'x/1','z/1'; 'z/1','error/2'; ...
    'x/1','states/1'; 'bounds/1','inputs/1'};
for i=1:size(edges,1)
    add_line(mdl,edges{i,1},edges{i,2},'autorouting','on');
end
run = sim(mdl);
states = run.get('cbX'); inputs = run.get('cbU');
assert(numel(states)==7 && numel(inputs)==7,'Q12 unexpected sample count');
assert(max(abs(states(:)-x(:)))<1e-10 && max(abs(inputs(1:6)-u(:)))<1e-10,...
    'Q12 Simulink mismatch');
disp('MATLAB and Simulink checks passed');
end
